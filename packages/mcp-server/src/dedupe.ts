// MCP-side idempotency records for non-command creations (project,
// scene, asset import). Scene commands rely on the executor's durable
// idempotency instead. A retry with the same key returns the original
// created id (AI-08).
import * as fs from 'node:fs';
import * as path from 'node:path';

interface DedupeRecord {
  kind: string;
  id: string;
  at: string;
}

export class DedupeStore {
  private readonly filePath: string;
  private records: Record<string, DedupeRecord> = {};

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, 'mcp-dedupe.json');
    if (fs.existsSync(this.filePath)) {
      try {
        this.records = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Record<string, DedupeRecord>;
      } catch {
        this.records = {};
      }
    }
  }

  get(key: string): DedupeRecord | undefined {
    return this.records[key];
  }

  put(key: string, kind: string, id: string): void {
    this.records[key] = { kind, id, at: new Date().toISOString() };
    const tmp = `${this.filePath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this.records, null, 2));
    fs.renameSync(tmp, this.filePath);
  }
}
