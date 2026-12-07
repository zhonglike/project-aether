// Three.js skeletal-animation binding (G3): per-entity cloned skinned
// hierarchies driven by @aether/animation's deterministic runtime.
//
// Fixes the pre-G3 defect where the backend created one mixer on the
// cached glTF object and handed out plain clones: clones were never
// animated and skinned meshes shared skeletons. Now every animated
// entity owns a SkeletonUtils clone + its own AnimationMixer whose
// action weights/times are driven from AnimatorRuntime blend output,
// so two entities sharing one asset animate independently and disposal
// is exact (stop actions, uncache mixer root, dispose clone resources).
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as skeletonClone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import {
  AnimatorRuntime, inspectGltfAnimation,
  type GltfAnimationInfo,
} from '@aether/animation';
import {
  validateStateMachine, type AnimStateMachineDef,
} from '@aether/engine-core';

export interface SkeletalEntityInfo {
  entityId: string;
  assetId: string;
  skinned: boolean;
  clips: { name: string; duration: number; hasRootMotion: boolean }[];
  skins: { joints: number; jointNames: string[] }[];
  state: string | null;
  stateTime: number;
  blends: { clip: string; weight: number; time: number }[];
  playing: boolean;
  speed: number;
  rootMotion: boolean;
  parameters: Record<string, number | boolean>;
  errors: string[];
}

export interface AnimationPreviewOverride {
  playing?: boolean;
  speed?: number;
  seek?: number;
  forceState?: string;
  params?: Record<string, number | boolean>;
}

interface LoadedAsset {
  gltf: GLTF;
  info: GltfAnimationInfo;
  skinned: boolean;
}

interface EntityAnim {
  assetId: string;
  root: THREE.Object3D;
  mixer: THREE.AnimationMixer | null;
  actions: Map<string, THREE.AnimationAction>;
  runtime: AnimatorRuntime | null;
  directClip: string;
  errors: string[];
  preview: AnimationPreviewOverride | null;
  /** Authored-definition signature; re-create runtime only when this changes. */
  signature: string;
  lastBlends: { clip: string; weight: number; time: number }[];
  lastState: string | null;
  lastStateTime: number;
  /** Game-runtime-driven blends (player mode); null = backend runtime drives. */
  externalBlends: { clip: string; weight: number; time: number }[] | null;
  externalParams: Record<string, number | boolean>;
  /** Last authored currentState applied; re-apply only on change so
   *  mirror re-syncs don't fight preview/runtime transitions. */
  lastAuthoredState: string | null;
}

/** Definition-only signature: per-frame presentation fields excluded. */
function defSignature(animator: Record<string, unknown> | undefined): string {
  if (!animator) return '';
  return JSON.stringify({
    sm: animator['stateMachine'] ?? null,
    clip: animator['clip'] ?? '',
    playing: animator['playing'] !== false,
    speed: animator['speed'] ?? 1,
    rootMotion: animator['rootMotion'] === true,
  });
}

const loader = new GLTFLoader();

export class SkeletalAnimator {
  private assets = new Map<string, LoadedAsset>();
  private entities = new Map<string, EntityAnim>();
  /** Visual root-motion offsets applied to entity roots (meters). */
  private rootOffsets = new Map<string, { x: number; y: number; z: number }>();

  get animatedEntityCount(): number { return this.entities.size; }
  get mixerCount(): number { return [...this.entities.values()].filter((e) => e.mixer).length; }
  get loadedAssetCount(): number { return this.assets.size; }

  /** Parse + inspect an asset once. Returns inspection errors (never throws). */
  async loadAsset(assetId: string, bytes: Uint8Array): Promise<string[]> {
    if (this.assets.has(assetId)) return this.assets.get(assetId)!.info.errors;
    const info = inspectGltfAnimation(bytes);
    try {
      const gltf = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, '');
      let skinned = false;
      gltf.scene.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned = true; });
      this.assets.set(assetId, { gltf, info, skinned });
      return info.errors;
    } catch (e) {
      const errors = [...info.errors, `glTF parse failed: ${(e as Error).message}`];
      this.assets.set(assetId, { gltf: null as unknown as GLTF, info: { ...info, errors }, skinned: false });
      return errors;
    }
  }

  hasAsset(assetId: string): boolean { return this.assets.has(assetId); }
  assetInfo(assetId: string): GltfAnimationInfo | null { return this.assets.get(assetId)?.info ?? null; }

  /**
   * Attach (or re-attach) an entity's animated model. Returns the
   * cloned root to add to the entity group, or null when the asset is
   * unusable (errors recorded on the entity info).
   */
  attach(entityId: string, assetId: string, animator: Record<string, unknown> | undefined): THREE.Object3D | null {
    const asset = this.assets.get(assetId);
    if (!asset || !asset.gltf) {
      this.detach(entityId);
      this.entities.set(entityId, {
        assetId, root: new THREE.Group(), mixer: null, actions: new Map(),
        runtime: null, directClip: '', errors: asset?.info.errors ?? [`asset ${assetId} not loaded`],
        preview: null, signature: '', lastBlends: [], lastState: null, lastStateTime: 0,
        externalBlends: null, externalParams: {}, lastAuthoredState: null,
      });
      return null;
    }
    const signature = defSignature(animator);
    const existing = this.entities.get(entityId);
    if (existing && existing.assetId === assetId && existing.signature === signature && existing.mixer) {
      this.applyPresentation(existing, animator);
      return existing.root;
    }
    this.detach(entityId);
    const root = (asset.skinned ? skeletonClone(asset.gltf.scene) : asset.gltf.scene.clone(true)) as THREE.Object3D;
    root.name = `anim:${entityId}`;
    const errors: string[] = [...asset.info.errors];
    let runtime: AnimatorRuntime | null = null;
    let directClip = '';
    const mixer = new THREE.AnimationMixer(root);
    const actions = new Map<string, THREE.AnimationAction>();
    for (const clip of asset.gltf.animations) {
      const action = mixer.clipAction(clip);
      action.enabled = true;
      action.setEffectiveWeight(0);
      action.play();
      actions.set(clip.name, action);
    }
    if (animator) {
      const sm = animator['stateMachine'] as AnimStateMachineDef | null;
      if (sm) {
        const smErrors = validateStateMachine(sm, asset.info.clips);
        if (smErrors.length > 0) {
          errors.push(...smErrors.map((e) => `state machine: ${e}`));
        } else {
          try {
            runtime = new AnimatorRuntime(sm, asset.info.clips);
            runtime.playing = animator['playing'] !== false;
            runtime.speed = typeof animator['speed'] === 'number' ? animator['speed'] : 1;
            runtime.rootMotion = animator['rootMotion'] === true;
            const params = (animator['parameters'] ?? {}) as Record<string, number | boolean>;
            for (const [k, v] of Object.entries(params)) {
              try { runtime.setParam(k, v); } catch (e) { errors.push((e as Error).message); }
            }
            const cs = animator['currentState'];
            if (typeof cs === 'string' && cs !== '' && cs !== runtime.state) {
              try { runtime.play(cs, 0); } catch (e) { errors.push((e as Error).message); }
            }
          } catch (e) {
            errors.push((e as Error).message);
          }
        }
      } else {
        directClip = typeof animator['clip'] === 'string' ? animator['clip'] : '';
        if (directClip && !actions.has(directClip)) {
          errors.push(`Animator.clip '${directClip}' is not a clip of asset ${assetId}`);
        }
      }
    }
    this.entities.set(entityId, {
      assetId, root, mixer, actions, runtime, directClip, errors,
      preview: null, signature, lastBlends: [], lastState: null, lastStateTime: 0,
      externalBlends: null, externalParams: {}, lastAuthoredState: null,
    });
    this.applyPresentation(this.entities.get(entityId)!, animator);
    this.applyBlends(entityId, 0);
    return root;
  }

  /** Apply per-frame presentation fields without rebuilding anything. */
  private applyPresentation(ent: EntityAnim, animator: Record<string, unknown> | undefined): void {
    if (!animator) { ent.externalBlends = null; return; }
    const blends = animator['animBlends'];
    if (Array.isArray(blends)) {
      ent.externalBlends = blends
        .filter((b): b is { clip: string; weight: number; time: number } =>
          !!b && typeof b === 'object' && typeof (b as { clip?: unknown }).clip === 'string')
        .map((b) => ({ clip: b.clip, weight: typeof b.weight === 'number' ? b.weight : 0, time: typeof b.time === 'number' ? b.time : 0 }));
      ent.lastState = typeof animator['currentState'] === 'string' ? animator['currentState'] : ent.lastState;
      ent.lastStateTime = typeof animator['animStateTime'] === 'number' ? animator['animStateTime'] : ent.lastStateTime;
      ent.externalParams = (animator['parameters'] ?? {}) as Record<string, number | boolean>;
    } else {
      ent.externalBlends = null;
      if (ent.runtime) {
        const params = (animator['parameters'] ?? {}) as Record<string, number | boolean>;
        for (const [k, v] of Object.entries(params)) {
          try { ent.runtime.setParam(k, v); } catch { /* param not in machine */ }
        }
        const cs = animator['currentState'];
        if (typeof cs === 'string' && cs !== '' && cs !== ent.lastAuthoredState) {
          ent.lastAuthoredState = cs;
          if (cs !== ent.runtime.state) {
            try { ent.runtime.play(cs, 0.15); } catch { /* unknown state: keep current */ }
          }
        }
      }
    }
  }

  /** Update authored Animator data without rebuilding the clone when possible. */
  syncAnimator(entityId: string, animator: Record<string, unknown> | undefined): void {
    const ent = this.entities.get(entityId);
    if (!ent || !ent.mixer) return;
    if (defSignature(animator) === ent.signature) {
      this.applyPresentation(ent, animator);
      return;
    }
    // Definition changed: re-attach (clone rebuilt; correctness first).
    this.attach(entityId, ent.assetId, animator);
  }

  setPreview(entityId: string, preview: AnimationPreviewOverride | null): void {
    const ent = this.entities.get(entityId);
    if (!ent) return;
    ent.preview = preview;
    if (preview?.seek !== undefined && ent.runtime) {
      try { ent.runtime.seek(preview.seek); } catch { /* surfaced via info errors on next sync */ }
      // Seeking a preview re-centres root-motion offset so the model
      // returns to its authored position instead of drifting away.
      this.rootOffsets.delete(entityId);
      ent.root.position.set(0, 0, 0);
    }
    if (preview?.forceState && ent.runtime) {
      try { ent.runtime.play(preview.forceState, 0); } catch { /* ignore */ }
    }
    if (preview?.params && ent.runtime) {
      for (const [k, v] of Object.entries(preview.params)) {
        try { ent.runtime.setParam(k, v); } catch { /* ignore */ }
      }
    }
  }

  /** Feed runtime parameters (game runtime → presentation). */
  setRuntimeParams(entityId: string, params: Record<string, number | boolean>): void {
    const ent = this.entities.get(entityId);
    if (!ent?.runtime) return;
    for (const [k, v] of Object.entries(params)) {
      try { ent.runtime.setParam(k, v); } catch { /* param not in this machine */ }
    }
  }

  triggerRuntime(entityId: string, name: string): void {
    const ent = this.entities.get(entityId);
    if (!ent?.runtime) return;
    try { ent.runtime.setTrigger(name); } catch { /* not a trigger here */ }
  }

  /** Advance all animators by dt seconds (presentation clock). */
  update(dt: number): void {
    for (const [entityId, ent] of this.entities) {
      if (!ent.mixer) continue;
      this.applyBlends(entityId, dt);
      ent.mixer.update(0); // weights/times already set explicitly
    }
  }

  private applyBlends(entityId: string, dt: number): void {
    const ent = this.entities.get(entityId);
    if (!ent || !ent.mixer) return;
    if (ent.externalBlends) {
      // Player mode: the game runtime owns the animator; mirror its blends.
      const active = new Set<string>();
      for (const b of ent.externalBlends) {
        const action = ent.actions.get(b.clip);
        if (!action) continue;
        active.add(b.clip);
        action.enabled = true;
        action.setEffectiveWeight(b.weight);
        action.time = b.time;
        action.paused = false;
      }
      for (const [name, action] of ent.actions) {
        if (!active.has(name)) action.setEffectiveWeight(0);
      }
      ent.lastBlends = ent.externalBlends;
      return;
    }
    if (ent.runtime) {
      const rt = ent.runtime;
      const savedPlaying = rt.playing;
      const savedSpeed = rt.speed;
      if (ent.preview) {
        if (ent.preview.playing !== undefined) rt.playing = ent.preview.playing;
        if (ent.preview.speed !== undefined) rt.speed = ent.preview.speed;
        // Preview parameters win over authored ones while a preview is
        // active (authored syncs would otherwise reset them each frame).
        if (ent.preview.params) {
          for (const [k, v] of Object.entries(ent.preview.params)) {
            try { rt.setParam(k, v); } catch { /* param not in machine */ }
          }
        }
      }
      const tick = rt.update(dt);
      rt.playing = savedPlaying;
      rt.speed = savedSpeed;
      ent.lastState = tick.state;
      ent.lastStateTime = tick.stateTime;
      ent.lastBlends = tick.blends.map((b) => ({ clip: b.clip, weight: b.weight, time: b.time }));
      const active = new Set<string>();
      for (const b of tick.blends) {
        const action = ent.actions.get(b.clip);
        if (!action) continue;
        active.add(b.clip);
        action.enabled = true;
        action.setEffectiveWeight(b.weight);
        action.time = b.time;
        action.paused = false;
      }
      for (const [name, action] of ent.actions) {
        if (!active.has(name)) action.setEffectiveWeight(0);
      }
      if (rt.rootMotion) {
        const d = rt.consumeRootDelta();
        const off = this.rootOffsets.get(entityId) ?? { x: 0, y: 0, z: 0 };
        off.x += d.x; off.y += d.y; off.z += d.z;
        this.rootOffsets.set(entityId, off);
        ent.root.position.set(off.x, off.y, off.z);
      } else {
        rt.consumeRootDelta();
      }
    } else if (ent.directClip) {
      const action = ent.actions.get(ent.directClip);
      if (action) {
        action.setEffectiveWeight(1);
        action.paused = false;
        if (dt > 0) {
          const dur = action.getClip().duration;
          action.time = dur > 0 ? (action.time + dt) % dur : 0;
        }
        ent.lastBlends = [{ clip: ent.directClip, weight: 1, time: action.time }];
        ent.lastState = ent.directClip;
        ent.lastStateTime = action.time;
      }
    }
  }

  info(entityId: string): SkeletalEntityInfo | null {
    const ent = this.entities.get(entityId);
    if (!ent) return null;
    const asset = this.assets.get(ent.assetId);
    return {
      entityId,
      assetId: ent.assetId,
      skinned: asset?.skinned ?? false,
      clips: (asset?.info.clips ?? []).map((c) => ({ name: c.name, duration: c.duration, hasRootMotion: !!c.rootTrack })),
      skins: (asset?.info.skins ?? []).map((s) => ({ joints: s.joints, jointNames: s.jointNames })),
      state: ent.lastState,
      stateTime: ent.lastStateTime,
      blends: ent.lastBlends,
      playing: ent.preview?.playing ?? ent.runtime?.playing ?? true,
      speed: ent.preview?.speed ?? ent.runtime?.speed ?? 1,
      rootMotion: ent.runtime?.rootMotion ?? false,
      parameters: ent.externalBlends ? ent.externalParams : (ent.runtime?.paramsSnapshot() ?? {}),
      errors: ent.errors,
    };
  }

  /** Remove an entity's animation instance and dispose its resources. */
  detach(entityId: string): void {
    const ent = this.entities.get(entityId);
    if (!ent) return;
    if (ent.mixer) {
      ent.mixer.stopAllAction();
      ent.mixer.uncacheRoot(ent.root);
    }
    ent.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = (mesh as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else if (mat) mat.dispose();
      const skinned = o as THREE.SkinnedMesh;
      if (skinned.skeleton) skinned.skeleton.dispose();
    });
    ent.root.removeFromParent();
    this.entities.delete(entityId);
    this.rootOffsets.delete(entityId);
  }

  /** Drop a loaded asset; entities using it are detached first. */
  unloadAsset(assetId: string): void {
    for (const [entityId, ent] of [...this.entities]) {
      if (ent.assetId === assetId) this.detach(entityId);
    }
    const asset = this.assets.get(assetId);
    if (asset?.gltf) {
      asset.gltf.scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const mat = (mesh as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      });
    }
    this.assets.delete(assetId);
  }

  dispose(): void {
    for (const entityId of [...this.entities.keys()]) this.detach(entityId);
    for (const assetId of [...this.assets.keys()]) this.unloadAsset(assetId);
  }
}
