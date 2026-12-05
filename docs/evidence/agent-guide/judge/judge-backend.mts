// JUDGE script (independent): backend + Core Host with Ember Vale opened
// from its saved SceneStore form, then kill -9 the Host and verify
// crash recovery (state hash consistent, fencing epoch advances).
// Run after build-exam.mts. Evidence: judge/judge-backend.json
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Checks, WORK } from '../../../ai-authoring/examples/exam-adventure/exam-lib.mts';

const checks = new Checks();
const BASE = 'http://127.0.0.1:8139';
const DATA = '/tmp/judge-backend-data';
fs.rmSync(DATA, { recursive: true, force: true });
fs.mkdirSync(DATA, { recursive: true });

const server: ChildProcess = spawn('services/backend/.venv/bin/uvicorn',
  ['app.main:app', '--app-dir', 'services/backend', '--host', '127.0.0.1', '--port', '8139'],
  { env: { ...process.env, AETHER_DATA_DIR: DATA, AETHER_DEV: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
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
  try { json = JSON.parse(text) as Record<string, unknown>; } catch { json = { raw: text.slice(0, 300) }; }
  return { status: res.status, json };
}
function stateHashOf(state: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(state)).digest('hex');
}
function hostPid(sceneDir: string): number | null {
  const lockFile = path.join(sceneDir, 'authority.lock.json');
  if (fs.existsSync(lockFile)) {
    try {
      const j = JSON.parse(fs.readFileSync(lockFile, 'utf8')) as { pid?: number; hostPid?: number };
      if (j.pid) return j.pid;
      if (j.hostPid) return j.hostPid;
    } catch { /* fall through */ }
  }
  try {
    const out = execFileSync('pgrep', ['-f', 'core-host'], { encoding: 'utf8', timeout: 10000 });
    const pids = out.trim().split('\n').map(Number).filter((n) => n > 0);
    return pids[0] ?? null;
  } catch { return null; }
}

const evidence: Record<string, unknown> = { stage: 'JUDGE-backend-crash-recovery' };
try {
  let healthy = false;
  for (let i = 0; i < 60 && !healthy; i++) {
    try { healthy = (await req('GET', '/api/health')).status === 200; } catch { /* retry */ }
    if (!healthy) await new Promise((r) => setTimeout(r, 500));
  }
  checks.check('backend health (fresh data dir)', healthy, serverLog.slice(-160));

  const session = await req('GET', '/api/dev/session');
  const token = String(session.json['token'] ?? '');
  checks.check('dev session token', token.length > 0);

  const project = await req('POST', '/api/projects', { name: 'Judge Ember Vale' }, token);
  const projectId = String(project.json['id'] ?? '');
  const sceneRes = await req('POST', `/api/projects/${projectId}/scenes`, { name: 'Ember Vale (judge)' }, token);
  const sceneId = String(sceneRes.json['id'] ?? '');
  checks.check('project+scene created', projectId.length > 0 && sceneId.length > 0, `${projectId}/${sceneId}`);

  // Open once so the backend creates the scene store dir, close, then
  // install Ember Vale's saved SceneStore form into it.
  const open0 = await req('POST', `/api/scenes/${sceneId}/open`, undefined, token);
  checks.check('initial open ok', open0.status === 200, JSON.stringify(open0.json).slice(0, 140));
  await req('POST', `/api/scenes/${sceneId}/close`, undefined, token);
  await new Promise((r) => setTimeout(r, 800));

  const sceneDir = path.join(DATA, 'projects', projectId, 'scenes', sceneId);
  const examStore = path.join(WORK, 'scene-store');
  checks.check('exam saved store exists', fs.existsSync(path.join(examStore, 'manifest.json')));
  for (const entry of fs.readdirSync(sceneDir)) {
    if (entry === 'core-host.json') continue;
    fs.rmSync(path.join(sceneDir, entry), { recursive: true, force: true });
  }
  fs.cpSync(examStore, sceneDir, { recursive: true });
  evidence['sceneDir'] = sceneDir;

  const open1 = await req('POST', `/api/scenes/${sceneId}/open`, undefined, token);
  checks.check('Ember Vale opened from saved form via backend', open1.status === 200, JSON.stringify(open1.json).slice(0, 200));
  const epoch1 = Number(open1.json['fencingEpoch'] ?? NaN);
  evidence['open1'] = open1.json;

  const state1 = await req('GET', `/api/scenes/${sceneId}/state`, undefined, token);
  const st1 = state1.json['state'] as { entities?: Record<string, unknown>; sceneId?: string } | undefined;
  const entityCount = st1?.entities ? Object.keys(st1.entities).length : 0;
  const hash1 = stateHashOf(st1);
  const rev1 = Number(state1.json['revision']);
  checks.check('state shows Ember Vale entities', entityCount >= 140, `${entityCount} entities rev=${rev1}`);
  checks.check('beacon + warden present', !!st1?.entities?.['beacon'] && !!st1?.entities?.['warden']);
  evidence['beforeCrash'] = { revision: rev1, entityCount, stateHash: hash1, fencingEpoch: epoch1 };

  // Commit a probe command through the API (WAL append), then kill -9 Host.
  const probe = await req('POST', `/api/scenes/${sceneId}/commands`, {
    command: { commandId: 'judge-probe-1', actor: 'owner', baseRevision: rev1, type: 'scene.setSetting', params: { key: 'judgeProbe', value: 'pre-crash' } },
  }, token);
  checks.check('probe command committed', probe.json['status'] === 'committed', JSON.stringify(probe.json).slice(0, 140));
  const state2 = await req('GET', `/api/scenes/${sceneId}/state`, undefined, token);
  const hash2 = stateHashOf(state2.json['state']);
  const rev2 = Number(state2.json['revision']);
  checks.check('revision advanced by probe', rev2 === rev1 + 1, `${rev1} -> ${rev2}`);
  evidence['preKill'] = { revision: rev2, stateHash: hash2 };

  const pid = hostPid(sceneDir);
  checks.check('host pid located', pid !== null && pid > 0, `pid=${pid}`);
  process.kill(pid!, 'SIGKILL');
  evidence['killedHostPid'] = pid;
  await new Promise((r) => setTimeout(r, 1500));
  let alive = true;
  try { process.kill(pid!, 0); } catch { alive = false; }
  checks.check('host process dead after SIGKILL', !alive);

  // Reopen: backend must start a fresh Host that recovers from WAL/checkpoint.
  const open2 = await req('POST', `/api/scenes/${sceneId}/open`, undefined, token);
  checks.check('scene reopened after host kill', open2.status === 200, JSON.stringify(open2.json).slice(0, 200));
  const epoch2 = Number(open2.json['fencingEpoch'] ?? NaN);
  evidence['open2'] = open2.json;
  checks.check('fencing epoch advanced', Number.isFinite(epoch2) && epoch2 > epoch1, `${epoch1} -> ${epoch2}`);

  const state3 = await req('GET', `/api/scenes/${sceneId}/state`, undefined, token);
  const hash3 = stateHashOf(state3.json['state']);
  const rev3 = Number(state3.json['revision']);
  checks.check('recovered revision matches pre-kill', rev3 === rev2, `${rev3} vs ${rev2}`);
  checks.check('recovered state hash identical to pre-kill', hash3 === hash2, `${hash3.slice(0, 12)} vs ${hash2.slice(0, 12)}`);
  evidence['recovered'] = { revision: rev3, stateHash: hash3, fencingEpoch: epoch2 };

  // Authority usable after recovery: another commit + undo round-trip.
  const probe2 = await req('POST', `/api/scenes/${sceneId}/commands`, {
    command: { commandId: 'judge-probe-2', actor: 'owner', baseRevision: rev3, type: 'scene.setSetting', params: { key: 'judgeProbe', value: 'post-recovery' } },
  }, token);
  checks.check('post-recovery commit works', probe2.json['status'] === 'committed');
  const undo = await req('POST', `/api/scenes/${sceneId}/undo`, {}, token);
  checks.check('post-recovery undo works', undo.json['status'] === 'committed');
  const state4 = await req('GET', `/api/scenes/${sceneId}/state`, undefined, token);
  checks.check('undo restored recovered hash', stateHashOf(state4.json['state']) === hash2);

  const close = await req('POST', `/api/scenes/${sceneId}/close`, undefined, token);
  checks.check('clean close after recovery', close.status === 200);
} finally {
  server.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 1000));
  server.kill('SIGKILL');
}
evidence['checks'] = checks.results;
fs.mkdirSync('docs/evidence/agent-guide/judge', { recursive: true });
fs.writeFileSync('docs/evidence/agent-guide/judge/judge-backend.json', `${JSON.stringify(evidence, null, 2)}\n`);
console.log(`PASS judge-backend: ${checks.passed} checks`);
