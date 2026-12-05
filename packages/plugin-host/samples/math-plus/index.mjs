// Math Plus sample plugin (M27): registers two M14 script nodes.
// clamp-lerp is pure (no scene access). threshold-flag is an effect
// node: it returns a game.setFlag intent carrying its capability badge
// (game.flag); the M14 adapter checks the graph's declared permissions
// and idempotency before any sink executes it.
export default {
  async activate(api) {
    api.log('info', 'math-plus nodes registered');
  },
  nodes: {
    'plugin.math-plus.clamp-lerp': (req) => {
      const a = Number(req.inputs.a ?? 0);
      const b = Number(req.inputs.b ?? 0);
      const t = Math.min(1, Math.max(0, Number(req.inputs.t ?? 0)));
      return { outputs: { value: a + (b - a) * t } };
    },
    'plugin.math-plus.threshold-flag': (req) => {
      const value = Number(req.inputs.value ?? 0);
      const threshold = Number(req.params.threshold ?? 0.5);
      const flag = String(req.params.flag ?? 'math-plus-flag');
      return {
        outputs: {},
        intents: [{
          capability: 'game.flags',
          type: 'game.setFlag',
          params: { flag, value: value >= threshold },
        }],
      };
    },
  },
};
