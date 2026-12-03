// Seed the player shell's bundled demo scenes (standalone JSON, no backend).
import { mkdirSync, writeFileSync } from 'node:fs';
import { buildDemoScene1, buildDemoScene2 } from './game-demo-builder.mts';

const dir = new URL('../apps/player/public/scenes/', import.meta.url).pathname;
mkdirSync(dir, { recursive: true });
for (const [name, scene] of [['scene1', buildDemoScene1()], ['scene2', buildDemoScene2()]] as const) {
  const path = `${dir}${name}.json`;
  writeFileSync(path, JSON.stringify(scene));
  console.log(`wrote ${path} (${Object.keys(scene.entities).length} entities)`);
}
