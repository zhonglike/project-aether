// Scatter Tool sample plugin (M27). Demonstrates: snapshot read,
// atomic transaction submission as the plugin actor, scoped storage,
// and undo of its own edits — all through the capability gate.
let api;

export default {
  async activate(pluginApi) {
    api = pluginApi;
    api.log('info', 'scatter-tool activated');
  },
  commands: {
    async scatter(args) {
      const count = Math.min(64, Math.max(1, Math.floor(Number(args.count ?? 8))));
      const radius = Number(args.radius ?? 5);
      const cx = Number(args.centerX ?? 0);
      const cz = Number(args.centerZ ?? 0);
      const prefix = String(args.namePrefix ?? 'Scatter');
      const snapshot = await api.scene.getSnapshot();
      const run = Number((await api.storage.get('runCounter')) ?? 0) + 1;
      const commands = [];
      for (let i = 0; i < count; i++) {
        const angle = (i / count) * Math.PI * 2;
        commands.push({
          type: 'entity.create',
          params: {
            entityId: `scatter-${run}-${i}`,
            name: `${prefix} ${run}-${i}`,
            tags: ['scatter-tool'],
            components: {
              Transform: {
                position: { x: cx + Math.cos(angle) * radius, y: 0, z: cz + Math.sin(angle) * radius },
                rotation: { x: 0, y: 0, z: 0 },
                scale: { x: 1, y: 1, z: 1 },
              },
            },
          },
        });
      }
      const result = await api.scene.submitTransaction({
        transactionId: `scatter-tool:run:${run}`,
        baseRevision: snapshot.revision,
        commands,
      });
      if (result.status === 'committed') {
        await api.storage.set('runCounter', run);
        await api.storage.set('lastRun', { run, count, revision: result.revision });
      }
      return { run, count, result };
    },
    async 'undo-last'() {
      return api.scene.undoOwn();
    },
  },
};
