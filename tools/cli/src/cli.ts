#!/usr/bin/env node
// aether CLI entry. Commands: doctor (F10 read-only health check).
import * as path from 'node:path';
import { renderDoctorReport, runDoctor } from './doctor.js';

function usage(): string {
  return [
    'aether — Project Aether CLI',
    '',
    '用法 Usage:',
    '  aether doctor [--project <dir>] [--json] [--strict]',
    '',
    'doctor 只读检查项目健康（环境/结构/依赖/配置/资产引用/许可/测试清单），',
    '只打印修复建议、永不自动执行。退出码：0 健康 / 1 有问题 / 2 检查失败。',
  ].join('\n');
}

function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log(usage());
    return cmd ? 0 : 2;
  }
  if (cmd !== 'doctor') {
    console.error(`unknown command: ${cmd}\n\n${usage()}`);
    return 2;
  }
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

process.exit(main(process.argv.slice(2)));
