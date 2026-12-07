// G3 (2.3.0): the M31 presentation-side AnimationStateMachine is
// replaced by the deterministic AnimatorRuntime in @aether/animation
// (validated state machines, crossfade blending, root motion) bound
// to Three.js by SkeletalAnimator. This module re-exports the new
// surface so renderer consumers have one import site.
export { AnimatorRuntime } from '@aether/animation';
export type { AnimTickResult, AnimBlendEntry, AnimatorSnapshot } from '@aether/animation';
export * from './skeletal-animation.js';
