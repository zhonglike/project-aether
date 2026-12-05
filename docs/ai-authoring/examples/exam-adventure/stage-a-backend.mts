// Exam Stage A (environment + backend path): update-check, doctor, and
// the HTTP authoring flow from guide ch.00 against a real backend.
// Run: ./node_modules/.bin/tsx docs/ai-authoring/examples/exam-adventure/stage-a-backend.mts
// Evidence: docs/evidence/agent-guide/stage-a.json
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Checks, WORK, writeEvidence } from './exam-lib.mts';

const checks = new Checks();
const BASE = 'http://127.0.0.1:8137';
const transcript: { step: string; detail: string }[] = [];
function note(step: string, detail: string): void {
  transcript.push({ step, detail });
  console.log(`  ${step}: ${detail}`);
}

// 1) Mandatory startup update-check (guide rule).
const uc = execFileSync('./node_modules/.bin/tsx', ['tools/cli/src/cli.ts', 'update-check', '--project', '.', '--json'], { timeout: 60000, encoding: 'utf8' });
const ucJson = JSON.parse(uc) as { current?: string; latest?: string; updateAvailable?: boolean; skipped?: boolean };
note('update-check', JSON.stringify(ucJson));
checks.check('update-check ran (exit 0)', true, `current=${ucJson.current ?? '?'} updateAvailable=${ucJson.updateAvailable ?? '?'}`);

// 2) Doctor (read-only health).
let doctorExit = 0;
let doctorOut = '';
try {
  doctorOut = execFileSync('./node_modules/.bin/tsx', ['tools/cli/src/cli.ts', 'doctor', '--project', '.', '--json'], { timeout: 120000, encoding: 'utf8' });
} catch (e) {
  doctorExit = (e as { status?: number }).status ?? 2;
  doctorOut = String((e as { stdout?: string }).stdout ?? '');
}
const doctorJson = JSON.parse(doctorOut) as { healthy?: boolean; checks?: { id: string; findings?: { severity: string; message: string }[] }[] };
note('doctor', `exit=${doctorExit} healthy=${doctorJson.healthy}`);
checks.check('doctor executed', doctorExit === 0 || doctorExit === 1, `exit ${doctorExit}`);
const doctorProblems = (doctorJson.checks ?? [])
  .flatMap((c) => (c.findings ?? []).filter((f) => f.severity === 'error' || f.severity === 'warning').map((f) => ({ check: c.id, ...f })));
note('doctor problems', doctorProblems.length ? JSON.stringify(doctorProblems) : 'none');

// 3) Backend over HTTP.
fs.mkdirSync(path.join(WORK, 'backend-data'), { recursive: true });
const server: ChildProcess = spawn('services/backend/.venv/bin/uvicorn',
  ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8137'],
  { env: { ...process.env, AETHER_DATA_DIR: path.join(WORK, 'backend-data'), AETHER_DEV: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout?.on('data', (d) => { serverLog += String(d); });
server.stderr?.on('data', (d) => { serverLog += String(d); });

async function req(method: string, p: string, body?: unknown, token?: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Aether-Token': token } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(text) as Record<string, unknown>; } catch { json = { raw: text.slice(0, 200) }; }
  return { status: res.status, json };
}

try {
  let healthy = false;
  for (let i = 0; i < 60 && !healthy; i++) {
    try { healthy = (await req('GET', '/api/health')).status === 200; } catch { /* not up yet */ }
    if (!healthy) await new Promise((r) => setTimeout(r, 500));
  }
  checks.check('backend health', healthy, serverLog.slice(-200));
  note('GET /api/health', '200');

  const noAuth = await req('GET', '/api/projects');
  checks.check('unauthenticated request rejected', noAuth.status === 401 || noAuth.status === 403, `status ${noAuth.status}`);

  const session = await req('GET', '/api/dev/session');
  const token = String(session.json['token'] ?? '');
  checks.check('dev session token issued', session.status === 200 && token.length > 0);
  note('GET /api/dev/session', 'token acquired (value not recorded)');

  const project = await req('POST', '/api/projects', { name: 'Exam Stage A' }, token);
  const projectId = String(project.json['id'] ?? '');
  checks.check('project created', project.status === 200 && projectId.length > 0, projectId);
  note('POST /api/projects', projectId);

  const sceneRes = await req('POST', `/api/projects/${projectId}/scenes`, { name: 'Stage A Scene' }, token);
  const sceneId = String(sceneRes.json['id'] ?? '');
  checks.check('scene created', sceneRes.status === 200 && sceneId.length > 0, sceneId);
  note('POST /api/projects/{id}/scenes', sceneId);

  const open = await req('POST', `/api/scenes/${sceneId}/open`, undefined, token);
  checks.check('scene opened (Core Host started)', open.status === 200, JSON.stringify(open.json).slice(0, 160));
  note('POST /api/scenes/{id}/open', `revision=${open.json['revision']}`);

  const state1 = await req('GET', `/api/scenes/${sceneId}/state`, undefined, token);
  const rev1 = Number(state1.json['revision']);
  checks.check('state readable with revision', state1.status === 200 && Number.isFinite(rev1), `rev ${rev1}`);

  const cmd = await req('POST', `/api/scenes/${sceneId}/commands`, {
    command: { commandId: 'stage-a-1', actor: 'owner', baseRevision: rev1, type: 'entity.create', params: { entityId: 'hero', name: 'Hero' } },
  }, token);
  checks.check('entity.create committed via API', cmd.json['status'] === 'committed', JSON.stringify(cmd.json).slice(0, 160));
  note('POST /api/scenes/{id}/commands', String(cmd.json['status']));

  const state2 = await req('GET', `/api/scenes/${sceneId}/state`, undefined, token);
  const entities2 = (state2.json['state'] as { entities?: Record<string, unknown> })?.entities ?? {};
  checks.check('hero visible in state, revision advanced', 'hero' in entities2 && Number(state2.json['revision']) === rev1 + 1);

  const undo = await req('POST', `/api/scenes/${sceneId}/undo`, {}, token);
  checks.check('undo committed via API', undo.json['status'] === 'committed', JSON.stringify(undo.json).slice(0, 160));
  const state3 = await req('GET', `/api/scenes/${sceneId}/state`, undefined, token);
  const entities3 = (state3.json['state'] as { entities?: Record<string, unknown> })?.entities ?? {};
  checks.check('hero removed by undo', !('hero' in entities3));

  const history = await req('GET', `/api/scenes/${sceneId}/history?limit=5`, undefined, token);
  const entries = (history.json['entries'] as unknown[]) ?? [];
  checks.check('history timeline readable', history.status === 200 && entries.length > 0, `${entries.length} entries`);
  note('GET /api/scenes/{id}/history', `${entries.length} entries`);

  const close = await req('POST', `/api/scenes/${sceneId}/close`, undefined, token);
  checks.check('scene closed', close.status === 200, JSON.stringify(close.json).slice(0, 120));
} finally {
  server.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 1000));
  server.kill('SIGKILL');
}

writeEvidence('stage-a.json', {
  stage: 'A-environment-backend',
  updateCheck: ucJson,
  doctor: { exit: doctorExit, healthy: doctorJson.healthy, problems: doctorProblems },
  transcript,
  checks: checks.results,
});
console.log(`PASS stage-a-backend: ${checks.passed} checks`);
