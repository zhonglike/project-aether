// Scatter Tool v2 (M27 upgrade sample): adds a second outer ring when
// args.rings >= 2. Same plugin id, higher version — used to verify
// transactional upgrade/rollback.
let api;

export default {
  async activate(pluginApi) {
    api = pluginApi;
    api.log('info', 'scatter-tool v2 activated');
  },
  commands: {
    async scatter(args) {
      const count = Math.min(64, Math.max(1, Math.floor(Number(args.count ?? 8))));
      const radius = Number(args.radius ?? 5);
      const rings = Math.min(4, Math.max(1, Math.floor(Number(args.rings ?? 1))));
      const cx = Number(args.centerX ?? 0);
      const cz = Number(args.centerZ ?? 0);
      const prefix = String(args.namePrefix ?? 'Scatter');
      const snapshot = await api.scene.getSnapshot();
      const run = Number((await api.storage.get('runCounter')) ?? 0) + 1;
      const commands = [];
      for (let ring = 0; ring < rings; ring++) {
        for (let i = 0; i < count; i++) {
          const angle = (i / count) * Math.PI * 2 + ring * 0.3;
          const r = radius * (ring + 1);
          commands.push({
            type: 'entity.create',
            params: {
              entityId: `scatter-${run}-${ring}-${i}`,
              name: `${prefix} ${run} ring${ring}-${i}`,
              tags: ['scatter-tool'],
              components: {
                Transform: {
                  position: { x: cx + Math.cos(angle) * r, y: 0, z: cz + Math.sin(angle) * r },
                  rotation: { x: 0, y: 0, z: 0 },
                  scale: { x: 1, y: 1, z: 1 },
                },
              },
            },
          });
        }
      }
      const result = await api.scene.submitTransaction({
        transactionId: `scatter-tool:run:${run}`,
        baseRevision: snapshot.revision,
        commands,
      });
      if (result.status === 'committed') {
        await api.storage.set('runCounter', run);
        await api.storage.set('lastRun', { run, count: count * rings, rings, revision: result.revision });
      }
      return { run, count: count * rings, rings, version: '2.0.0', result };
    },
    async 'undo-last'() {
      return api.scene.undoOwn();
    },
  },
};
