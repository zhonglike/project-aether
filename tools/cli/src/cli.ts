#!/usr/bin/env node
// aether CLI entry. Commands: doctor (read-only health check),
// update-check (startup GitHub update check; always exits 0).
import * as path from 'node:path';
import { renderDoctorReport, runDoctor } from './doctor.js';
import { checkForUpdate, renderUpdateStatus, writeUpdateStatus } from './update-check.js';
import { runVersionCommand, type VersionCliOptions } from './version.js';
import { runBackupCommand, type BackupCliOptions } from './backup.js';
import { runMcpCommand, type McpCliOptions } from './mcp.js';

function usage(): string {
  return [
    'aether — Project Aether CLI',
    '',
    '用法 Usage:',
    '  aether doctor [--project <dir>] [--json] [--strict]',
    '  aether update-check [--project <dir>] [--data-dir <dir>] [--json] [--timeout-ms <n>]',
    '  aether version <info|list|diff|audit|check|migrate|snapshot|rollback> --project <dir> [--json]',
    '  aether backup <create|list|verify|restore|restore-new|rollback-restore|drill|prune> --project <dir> [--json]',
    '  aether mcp <serve|grant|revoke|list|audit-verify> [--backend <url>] [--data-dir <dir>] [--mcp-data-dir <dir>] [--json]',
    '    grant: --agent agent:<harness>:<name> --capability read|edit|admin [--project <id|*>] [--expires <iso>]',
    '    revoke: --grant <grantId>',
    '',
    'doctor 只读检查项目健康（环境/结构/依赖/配置/资产引用/许可/测试清单），',
    '只打印修复建议、永不自动执行。退出码：0 健康 / 1 有问题 / 2 检查失败。',
    '',
    'update-check 检查 GitHub 上是否有新版本（引擎每次启动都应运行，见 AGENTS.md）。',
    '检查失败（离线/超时）不影响启动，退出码恒为 0；结果写入 <data-dir>/update-status.json。',
    'Update check always exits 0; a failed check never blocks startup.',
  ].join('\n');
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log(usage());
    return cmd ? 0 : 2;
  }
  if (cmd === 'doctor') {
    let projectDir = process.cwd();
    let json = false;
    let strict = false;
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i]!;
      if (a === '--project') {
        const v = rest[++i];
        if (!v) { console.error('--project requires a directory'); return 2; }
        projectDir = path.resolve(v);
      } else if (a === '--json') json = true;
      else if (a === '--strict') strict = true;
      else { console.error(`unknown option: ${a}`); return 2; }
    }
    const report = runDoctor({ projectDir, strict });
    console.log(json ? JSON.stringify(report, null, 2) : renderDoctorReport(report));
    return report.exitCode;
  }
  if (cmd === 'update-check') {
    let projectDir = process.cwd();
    let dataDir: string | null = process.env['AETHER_DATA_DIR'] ?? null;
    let json = false;
    let timeoutMs: number | undefined;
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i]!;
      if (a === '--project') {
        const v = rest[++i];
        if (!v) { console.error('--project requires a directory'); return 2; }
        projectDir = path.resolve(v);
      } else if (a === '--data-dir') {
        const v = rest[++i];
        if (!v) { console.error('--data-dir requires a directory'); return 2; }
        dataDir = path.resolve(v);
      } else if (a === '--json') json = true;
      else if (a === '--timeout-ms') {
        const v = rest[++i];
        const n = v ? Number.parseInt(v, 10) : NaN;
        if (!Number.isFinite(n) || n <= 0) { console.error('--timeout-ms requires a positive number'); return 2; }
        timeoutMs = n;
      } else { console.error(`unknown option: ${a}`); return 2; }
    }
    const status = await checkForUpdate(timeoutMs === undefined ? { projectDir } : { projectDir, timeoutMs });
    try {
      writeUpdateStatus(dataDir ?? path.join(projectDir, 'data'), status);
    } catch {
      // Writing the status file must never fail startup either.
    }
    console.log(json ? JSON.stringify(status, null, 2) : renderUpdateStatus(status));
    return 0;
  }
  if (cmd === 'version') {
    const [sub, ...vrest] = rest;
    if (!sub) { console.error('aether version requires a subcommand (info|list|diff|audit|check|migrate|snapshot|rollback)'); return 2; }
    const opts: VersionCliOptions = { projectDir: process.cwd(), json: false, actor: 'owner' };
    for (let i = 0; i < vrest.length; i++) {
      const a = vrest[i]!;
      const need = (name: string): string => {
        const v = vrest[++i];
        if (!v) throw new Error(`${name} requires a value`);
        return v;
      };
      if (a === '--project') opts.projectDir = path.resolve(need('--project'));
      else if (a === '--project-id') opts.projectId = need('--project-id');
      else if (a === '--json') opts.json = true;
      else if (a === '--label') opts.label = need('--label');
      else if (a === '--from') opts.from = Number.parseInt(need('--from'), 10);
      else if (a === '--to') opts.to = Number.parseInt(need('--to'), 10);
      else if (a === '--file') opts.file = need('--file');
      else if (a === '--actor') opts.actor = need('--actor');
      else { console.error(`unknown option: ${a}`); return 2; }
    }
    try {
      return await runVersionCommand(sub, opts);
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      return 1;
    }
  }
  if (cmd === 'backup') {
    const [sub, ...vrest] = rest;
    if (!sub) { console.error('aether backup requires a subcommand (create|list|verify|restore|restore-new|rollback-restore|drill|prune)'); return 2; }
    const opts: BackupCliOptions = { projectDir: process.cwd(), json: false, actor: 'owner' };
    for (let i = 0; i < vrest.length; i++) {
      const a = vrest[i]!;
      const need = (name: string): string => {
        const v = vrest[++i];
        if (!v) throw new Error(`${name} requires a value`);
        return v;
      };
      if (a === '--project') opts.projectDir = path.resolve(need('--project'));
      else if (a === '--project-id') opts.projectId = need('--project-id');
      else if (a === '--json') opts.json = true;
      else if (a === '--label') opts.label = need('--label');
      else if (a === '--backup') opts.backupId = need('--backup');
      else if (a === '--keep-last') opts.keepLast = Number.parseInt(need('--keep-last'), 10);
      else if (a === '--target') opts.targetDir = need('--target');
      else if (a === '--actor') opts.actor = need('--actor');
      else { console.error(`unknown option: ${a}`); return 2; }
    }
    try {
      return await runBackupCommand(sub, opts);
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      return 1;
    }
  }
  if (cmd === 'mcp') {
    const [sub, ...mrest] = rest;
    if (!sub) { console.error('aether mcp requires a subcommand (serve|grant|revoke|list|audit-verify)'); return 2; }
    const opts: McpCliOptions = {
      backendUrl: (process.env['AETHER_BACKEND_URL'] ?? 'http://127.0.0.1:8000').replace(/\/$/, ''),
      dataDir: process.env['AETHER_DATA_DIR'] ? path.resolve(process.env['AETHER_DATA_DIR']) : path.join(process.cwd(), 'data'),
      mcpDataDir: process.env['AETHER_MCP_DATA_DIR'] ? path.resolve(process.env['AETHER_MCP_DATA_DIR']) : path.join(process.cwd(), 'data', 'mcp'),
      json: false,
    };
    for (let i = 0; i < mrest.length; i++) {
      const a = mrest[i]!;
      const need = (name: string): string => {
        const v = mrest[++i];
        if (!v) throw new Error(`${name} requires a value`);
        return v;
      };
      if (a === '--backend') opts.backendUrl = need('--backend').replace(/\/$/, '');
      else if (a === '--data-dir') opts.dataDir = path.resolve(need('--data-dir'));
      else if (a === '--mcp-data-dir') opts.mcpDataDir = path.resolve(need('--mcp-data-dir'));
      else if (a === '--json') opts.json = true;
      else if (a === '--agent') opts.agent = need('--agent');
      else if (a === '--project') opts.project = need('--project');
      else if (a === '--capability') opts.capability = need('--capability');
      else if (a === '--expires') opts.expires = need('--expires');
      else if (a === '--grant') opts.grantId = need('--grant');
      else { console.error(`unknown option: ${a}`); return 2; }
    }
    try {
      return await runMcpCommand(sub, opts);
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      return 1;
    }
  }
  console.error(`unknown command: ${cmd}\n\n${usage()}`);
  return 2;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => {
    // update-check path never reaches here (it catches internally); keep a
    // hard floor so a CLI crash is visible rather than silent.
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  },
);
