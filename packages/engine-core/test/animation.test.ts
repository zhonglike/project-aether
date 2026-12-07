import { describe, expect, it } from 'vitest';
import {
  builtinRegistry, emptyScene, CommandExecutor, MemoryPersistence,
  type CommandEnvelope,
} from '../src/index.js';

let seq = 0;
function cmd(ex: CommandExecutor, type: string, params: Record<string, unknown>, actor = 'owner'): CommandEnvelope {
  return { commandId: `anim-${++seq}`, actor, baseRevision: ex.currentRevision, type, params };
}

function makeExecutor() {
  const scene = emptyScene('scene-anim', 'Anim');
  const persistence = new MemoryPersistence(scene);
  const ex = new CommandExecutor({
    initialScene: scene, registry: builtinRegistry(), persistence,
    initialGrants: { owner: ['scene.edit', 'scene.force-undo'], viewer: [] },
  });
  return { ex, persistence };
}

const SM = {
  initialState: 'idle',
  parameters: [{ name: 'speed', type: 'float', default: 0 }],
  states: [
    { name: 'idle', clip: 'idle' },
    { name: 'walk', clip: 'walk' },
  ],
  transitions: [{ from: 'idle', to: 'walk', conditions: [{ param: 'speed', op: '>', value: 0.1 }] }],
};

async function hero(ex: CommandExecutor): Promise<void> {
  const r = await ex.submit(cmd(ex, 'entity.create', { entityId: 'hero', name: 'Hero' }));
  expect(r.status).toBe('committed');
}

describe('G3 animation M0 commands', () => {
  it('setStateMachine installs the Animator with defaults and initial state', async () => {
    const { ex } = makeExecutor();
    await hero(ex);
    const r = await ex.submit(cmd(ex, 'animation.setStateMachine', { entityId: 'hero', stateMachine: SM }));
    expect(r.status).toBe('committed');
    const anim = ex.getState().entities['hero']!.components['Animator']!;
    expect(anim['currentState']).toBe('idle');
    expect(anim['parameters']).toEqual({ speed: 0 });
    expect(anim['playing']).toBe(true);
    expect((anim['stateMachine'] as { states: unknown[] }).states).toHaveLength(2);
  });

  it('rejects an invalid state machine with the concrete defect', async () => {
    const { ex } = makeExecutor();
    await hero(ex);
    const bad = structuredClone(SM);
    bad.transitions.push({ from: 'idle', to: 'ghost', conditions: [] });
    const r = await ex.submit(cmd(ex, 'animation.setStateMachine', { entityId: 'hero', stateMachine: bad }));
    expect(r.status).toBe('rejected');
    expect(r.message).toContain("to 'ghost'");
    expect(ex.getState().entities['hero']!.components['Animator']).toBeUndefined();
  });

  it('setState / setParameter / setPlayback validate against the machine', async () => {
    const { ex } = makeExecutor();
    await hero(ex);
    await ex.submit(cmd(ex, 'animation.setStateMachine', { entityId: 'hero', stateMachine: SM }));
    let r = await ex.submit(cmd(ex, 'animation.setState', { entityId: 'hero', state: 'walk' }));
    expect(r.status).toBe('committed');
    expect(ex.getState().entities['hero']!.components['Animator']!['currentState']).toBe('walk');
    r = await ex.submit(cmd(ex, 'animation.setState', { entityId: 'hero', state: 'fly' }));
    expect(r.status).toBe('rejected');
    r = await ex.submit(cmd(ex, 'animation.setParameter', { entityId: 'hero', name: 'speed', value: 2.5 }));
    expect(r.status).toBe('committed');
    r = await ex.submit(cmd(ex, 'animation.setParameter', { entityId: 'hero', name: 'speed', value: true }));
    expect(r.status).toBe('rejected');
    r = await ex.submit(cmd(ex, 'animation.setParameter', { entityId: 'hero', name: 'mana', value: 1 }));
    expect(r.status).toBe('rejected');
    r = await ex.submit(cmd(ex, 'animation.setPlayback', { entityId: 'hero', playing: false, speed: 0.5, rootMotion: true }));
    expect(r.status).toBe('committed');
    const anim = ex.getState().entities['hero']!.components['Animator']!;
    expect(anim['playing']).toBe(false);
    expect(anim['rootMotion']).toBe(true);
    r = await ex.submit(cmd(ex, 'animation.setPlayback', { entityId: 'hero', speed: -1 }));
    expect(r.status).toBe('rejected');
  });

  it('commands on entities without an Animator are rejected explicitly', async () => {
    const { ex } = makeExecutor();
    await hero(ex);
    const r = await ex.submit(cmd(ex, 'animation.setState', { entityId: 'hero', state: 'idle' }));
    expect(r.status).toBe('rejected');
    expect(r.message).toContain('no Animator');
  });

  it('permission gate: actor without scene.edit cannot change animation state', async () => {
    const { ex } = makeExecutor();
    await hero(ex);
    const r = await ex.submit(cmd(ex, 'animation.setStateMachine', { entityId: 'hero', stateMachine: SM }, 'viewer'));
    expect(r.status).toBe('rejected');
  });

  it('undo restores the previous Animator state', async () => {
    const { ex } = makeExecutor();
    await hero(ex);
    await ex.submit(cmd(ex, 'animation.setStateMachine', { entityId: 'hero', stateMachine: SM }));
    await ex.submit(cmd(ex, 'animation.setState', { entityId: 'hero', state: 'walk' }));
    const u = await ex.undo('owner');
    expect(u.status).toBe('committed');
    expect(ex.getState().entities['hero']!.components['Animator']!['currentState']).toBe('idle');
  });

  it('animation state survives WAL recovery (restart consistency)', async () => {
    const { ex, persistence } = makeExecutor();
    await hero(ex);
    await ex.submit(cmd(ex, 'animation.setStateMachine', { entityId: 'hero', stateMachine: SM }));
    await ex.submit(cmd(ex, 'animation.setParameter', { entityId: 'hero', name: 'speed', value: 4 }));
    const ex2 = new CommandExecutor({
      initialScene: emptyScene('scene-anim', 'Anim'), registry: builtinRegistry(), persistence,
      initialGrants: { owner: ['scene.edit'] },
    });
    await ex2.recover();
    const anim = ex2.getState().entities['hero']!.components['Animator']!;
    expect(anim['parameters']).toEqual({ speed: 4 });
    expect(anim['currentState']).toBe('idle');
  });
});
