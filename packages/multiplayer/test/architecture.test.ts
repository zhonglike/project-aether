// M34 architecture assertion: the multiplayer package has NO direct
// scene-write path. All scene mutations go through AuthorityAdapter
// .submitCommand (M0). This test fails if anyone adds a store/WAL/
// executor import or a direct scene mutation to the package.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const SRC = new URL('../src', import.meta.url).pathname;

describe('M34 architecture', () => {
  it('MP-T20: no SceneStore/WAL/executor access in multiplayer sources', () => {
    const files = readdirSync(SRC).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(8);
    for (const f of files) {
      const src = readFileSync(join(SRC, f), 'utf8');
      expect(src, f).not.toMatch(/SceneStore|CommandExecutor|MemoryPersistence|submitTransaction/);
      expect(src, f).not.toMatch(/from '.*(store|wal|executor)\.js'/);
      expect(src, f).not.toMatch(/@aether\/engine-core\/node/);
    }
  });

  it('MP-T21: server mutates scenes only via authority.submitCommand', () => {
    const server = readFileSync(join(SRC, 'server.ts'), 'utf8');
    expect(server).toContain('this.authority.submitCommand');
    // No direct entity/scene writes in server or sim authority paths:
    // sim writes only its own session state (avatars/npcs/inventory).
    expect(server).not.toMatch(/\.entities\[[^\]]+\]\s*=/);
    const sim = readFileSync(join(SRC, 'sim.ts'), 'utf8');
    expect(sim).not.toMatch(/scene\.entities\[[^\]]+\]\s*=/);
    expect(sim).not.toMatch(/\.components\[[^\]]+\]\s*=/);
  });

  it('MP-T22: client SDK is browser-safe (no node imports)', () => {
    const client = readFileSync(join(SRC, 'client.ts'), 'utf8');
    expect(client).not.toMatch(/from 'node:/);
    expect(client).not.toMatch(/from '\.\/(server|session|tcp-transport|ws-transport)\.js'/);
    const protocol = readFileSync(join(SRC, 'protocol.ts'), 'utf8');
    expect(protocol).not.toMatch(/from 'node:/);
  });
});
