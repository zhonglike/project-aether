// M38 tool registry: catalog, discovery, manual registration, probing.
//
// Registry state is integrity-protected JSON. Discovery scans configured
// directories for *.tool.json definitions and probes catalog executables on
// PATH. A missing tool is reported unavailable — never faked available.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createCliTransport } from './cli.js';
import { createFileTransport } from './file.js';
import { createHttpTransport } from './http.js';
import { createMcpTransport } from './mcp.js';
import type { ScriptRegistry } from './scripts.js';
import { loadProtectedJson, saveProtectedJson } from './security.js';
import {
  TOOL_ERR, ToolError, type ToolDefinition, type ToolRecord, type ToolTransport, type TransportKind,
} from './types.js';

export function createTransports(opts: { assetsDir: string; pollMs?: number; scripts?: ScriptRegistry }): Record<TransportKind, ToolTransport> {
  return {
    cli: createCliTransport({ assetsDir: opts.assetsDir, ...(opts.scripts ? { scripts: opts.scripts } : {}) }),
    http: createHttpTransport(),
    file: createFileTransport(opts.pollMs !== undefined ? { pollMs: opts.pollMs } : {}),
    mcp: createMcpTransport(),
  };
}

export function builtinCatalog(): ToolDefinition[] {
  return [
    {
      id: 'blender',
      displayName: 'Blender',
      vendor: 'Blender Foundation',
      transport: 'cli',
      supportLevel: 'file-exchange',
      executable: 'blender',
      versionArgs: ['--version'],
      versionPattern: 'Blender\\s+(\\d+\\.\\d+(?:\\.\\d+)?)',
      operations: [
        {
          id: 'export-glb',
          description: 'Open a .blend file headlessly and export the scene as GLB',
          inputKinds: ['blend'],
          outputKinds: ['model'],
          argsTemplate: ['-b', '{input}', '--python', '{script:blender_export.py}', '--', '{outputDir}', '{param:outputName}'],
          defaultOutputName: 'blender-export.glb',
        },
      ],
      notes: 'Blender is not installed in this environment; probe reports unavailable and real execution stays PARTIALLY VERIFIED until Blender is installed.',
    },
    {
      id: 'ffmpeg',
      displayName: 'FFmpeg',
      vendor: 'FFmpeg project',
      transport: 'cli',
      supportLevel: 'verified',
      executable: 'ffmpeg',
      versionArgs: ['-version'],
      versionPattern: 'ffmpeg version\\s+(\\d+\\.\\d+(?:\\.\\d+)?)',
      operations: [
        {
          id: 'transcode-wav',
          description: 'Transcode an audio input to WAV',
          inputKinds: ['audio'],
          outputKinds: ['audio'],
          argsTemplate: ['-y', '-i', '{input}', '{output}'],
          defaultOutputName: 'output.wav',
        },
        {
          id: 'extract-frame',
          description: 'Extract the first frame of a video/image input as PNG',
          inputKinds: ['video', 'image'],
          outputKinds: ['image'],
          argsTemplate: ['-y', '-i', '{input}', '-frames:v', '1', '{output}'],
          defaultOutputName: 'frame.png',
        },
      ],
    },
    {
      id: 'python3',
      displayName: 'Python 3 (Aether bundled scripts)',
      vendor: 'Python Software Foundation',
      transport: 'cli',
      supportLevel: 'verified',
      executable: 'python3',
      versionArgs: ['--version'],
      versionPattern: 'Python\\s+(\\d+\\.\\d+(?:\\.\\d+)?)',
      operations: [
        {
          id: 'obj-to-glb',
          description: 'Convert an OBJ model to GLB with the bundled Aether script',
          inputKinds: ['model'],
          outputKinds: ['model'],
          argsTemplate: ['{script:obj_to_glb.py}', '{input}', '{output}'],
          defaultOutputName: 'converted.glb',
        },
        {
          id: 'inspect-model',
          description: 'Write a JSON inspection report for a model file',
          inputKinds: ['model'],
          outputKinds: ['data'],
          argsTemplate: ['{script:model_inspect.py}', '{input}', '{output}'],
          defaultOutputName: 'report.json',
        },
      ],
    },
    {
      id: 'node',
      displayName: 'Node.js',
      vendor: 'OpenJS Foundation',
      transport: 'cli',
      supportLevel: 'partial',
      executable: 'node',
      versionArgs: ['--version'],
      versionPattern: 'v(\\d+\\.\\d+(?:\\.\\d+)?)',
      operations: [],
      notes: 'No generic script operation is exposed; register a manual tool with a fixed script path to run Node-based tools.',
    },
    {
      id: 'blockbench',
      displayName: 'Blockbench',
      vendor: 'JannisX11',
      transport: 'cli',
      supportLevel: 'launch-only',
      executable: 'blockbench',
      versionArgs: ['--version'],
      operations: [],
      notes: 'Launch-only catalog entry; no headless asset API is claimed or verified.',
    },
    {
      id: 'substance-painter',
      displayName: 'Substance 3D Painter',
      vendor: 'Adobe',
      transport: 'file',
      supportLevel: 'file-exchange',
      operations: [
        {
          id: 'texture-export',
          description: 'Exchange a model for textured output via a configured drop directory',
          inputKinds: ['model'],
          outputKinds: ['texture', 'model'],
        },
      ],
      notes: 'File-exchange only; configure a drop directory and an external worker. No Substance API is claimed.',
    },
  ];
}

const TOOL_ID_RE = /^[a-z0-9][a-z0-9-_]*$/;

export function validateToolDefinition(def: ToolDefinition): void {
  if (!def || typeof def !== 'object') throw new ToolError(TOOL_ERR.VALIDATION, 'tool definition must be an object');
  if (!TOOL_ID_RE.test(def.id ?? '')) throw new ToolError(TOOL_ERR.VALIDATION, `invalid tool id: ${def.id}`);
  if (!def.displayName) throw new ToolError(TOOL_ERR.VALIDATION, 'tool displayName is required');
  if (!['cli', 'http', 'file', 'mcp'].includes(def.transport)) throw new ToolError(TOOL_ERR.VALIDATION, `invalid transport: ${def.transport}`);
  if (!Array.isArray(def.operations)) throw new ToolError(TOOL_ERR.VALIDATION, 'tool operations must be an array');
  const opIds = new Set<string>();
  for (const op of def.operations) {
    if (!op.id || opIds.has(op.id)) throw new ToolError(TOOL_ERR.VALIDATION, `duplicate or missing operation id in tool ${def.id}`);
    opIds.add(op.id);
  }
  if (def.transport === 'cli') {
    if (!def.executable) throw new ToolError(TOOL_ERR.VALIDATION, `cli tool ${def.id} requires an executable`);
    if (/[;|&$`\n\r]/.test(def.executable)) throw new ToolError(TOOL_ERR.VALIDATION, `cli executable contains shell metacharacters: ${def.executable}`);
  }
  if (def.transport === 'http' && def.endpoint) {
    try { new URL(def.endpoint); } catch { throw new ToolError(TOOL_ERR.VALIDATION, `invalid endpoint: ${def.endpoint}`); }
  }
  if (def.transport === 'mcp' && !def.mcpCommand && !def.mcpRecordedResponses) {
    throw new ToolError(TOOL_ERR.VALIDATION, `mcp tool ${def.id} requires mcpCommand or recorded responses`);
  }
}

interface RegistryPayload { version: 1; records: ToolRecord[] }

export class ToolRegistry {
  private records = new Map<string, ToolRecord>();
  private readonly file: string;

  constructor(private opts: {
    dir: string;
    transports: Record<TransportKind, ToolTransport>;
    configDirs?: string[];
    catalog?: ToolDefinition[];
  }) {
    fs.mkdirSync(opts.dir, { recursive: true });
    this.file = path.join(opts.dir, 'registry.json');
    const payload = loadProtectedJson<RegistryPayload>(this.file);
    if (payload) {
      for (const record of payload.records) this.records.set(record.definition.id, record);
    }
    for (const def of opts.catalog ?? builtinCatalog()) {
      if (!this.records.has(def.id)) {
        this.records.set(def.id, {
          definition: def,
          status: 'unavailable',
          capabilities: [],
          enabled: true,
          registeredAt: new Date().toISOString(),
          source: 'catalog',
          probeDetail: 'not probed yet',
        });
      }
    }
    this.save();
  }

  private save(): void {
    saveProtectedJson(this.file, { version: 1, records: [...this.records.values()] } satisfies RegistryPayload);
  }

  list(): ToolRecord[] {
    return [...this.records.values()].sort((a, b) => a.definition.id.localeCompare(b.definition.id));
  }

  get(id: string): ToolRecord | undefined {
    return this.records.get(id);
  }

  async register(def: ToolDefinition, source: 'manual' | 'discovered' = 'manual'): Promise<ToolRecord> {
    validateToolDefinition(def);
    const existing = this.records.get(def.id);
    const record: ToolRecord = {
      definition: def,
      status: existing?.status ?? 'unavailable',
      capabilities: existing?.capabilities ?? [],
      enabled: existing?.enabled ?? true,
      registeredAt: existing?.registeredAt ?? new Date().toISOString(),
      source,
    };
    this.records.set(def.id, record);
    this.save();
    return this.probe(def.id);
  }

  async probe(id: string): Promise<ToolRecord> {
    const record = this.records.get(id);
    if (!record) throw new ToolError(TOOL_ERR.TOOL_NOT_FOUND, `tool ${id} is not registered`);
    const transport = this.opts.transports[record.definition.transport];
    const result = await transport.probe(record.definition);
    record.status = result.status;
    if (result.version) record.version = result.version; else delete record.version;
    record.capabilities = result.capabilities;
    record.probeDetail = result.detail;
    if (result.executablePath) record.executablePath = result.executablePath; else delete record.executablePath;
    record.lastProbeAt = new Date().toISOString();
    this.save();
    return record;
  }

  async probeAll(): Promise<ToolRecord[]> {
    const out: ToolRecord[] = [];
    for (const record of this.list()) out.push(await this.probe(record.definition.id));
    return out;
  }

  setEnabled(id: string, enabled: boolean): ToolRecord {
    const record = this.records.get(id);
    if (!record) throw new ToolError(TOOL_ERR.TOOL_NOT_FOUND, `tool ${id} is not registered`);
    record.enabled = enabled;
    this.save();
    return record;
  }

  /** Scan config directories for *.tool.json definitions, then probe everything. */
  async discover(): Promise<{ discovered: string[]; errors: string[]; tools: ToolRecord[] }> {
    const discovered: string[] = [];
    const errors: string[] = [];
    for (const dir of this.opts.configDirs ?? []) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir)) {
        if (!entry.endsWith('.tool.json')) continue;
        try {
          const def = JSON.parse(fs.readFileSync(path.join(dir, entry), 'utf8')) as ToolDefinition;
          validateToolDefinition(def);
          const existing = this.records.get(def.id);
          this.records.set(def.id, {
            definition: def,
            status: existing?.status ?? 'unavailable',
            capabilities: existing?.capabilities ?? [],
            enabled: existing?.enabled ?? true,
            registeredAt: existing?.registeredAt ?? new Date().toISOString(),
            source: 'discovered',
          });
          discovered.push(def.id);
        } catch (err) {
          errors.push(`${entry}: ${(err as Error).message}`);
        }
      }
    }
    this.save();
    const tools = await this.probeAll();
    return { discovered, errors, tools };
  }
}
