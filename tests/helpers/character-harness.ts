/**
 * Node harness for the runtime character controller (src/engines/character/runtime/character.ts `addCharacter`):
 * a mocked BuildContext, so every layer of the controller (idle, actions, locomotion, contact models, arm IK, look,
 * face) runs exactly as in the browser, without WebGL. Used by the purity and the legacy byte-exact tests.
 *
 * `@` targets: the harness builds no props, so a `@prop[.part]` target resolves from `targets` (fixed positions),
 * and a `@cast[.part]` target from another character built in the same harness context (`buildShot`).
 */
import crypto from 'node:crypto';
import * as THREE from 'three';
import type { CharacterPlacement, Vec3 } from '../../src/core/schema.js';
import { characters, type CharacterDef } from '../../src/engines/character/characters.js';
import { addCharacter } from '../../src/engines/character/runtime/character.js';
import { JOINTS } from '../../src/engines/character/runtime/clips.js';
import { resolveAnchor } from '../../src/engines/render/library/catalog.js';

// labelTexture (outfit badges, tablet screens) draws on a canvas: the drawing is irrelevant here
const noop: unknown = new Proxy(function () {}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 10 }) : noop), apply: () => noop });
const g = globalThis as { document?: unknown };
g.document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => noop, style: {} }) };

export { THREE };

export interface HarnessCharacter {
  /** characters.ts key, or a full definition */
  character: string | CharacterDef;
  placement: Partial<CharacterPlacement> & { cast: string; at: CharacterPlacement['at']; actions: CharacterPlacement['actions'] };
}

export interface HarnessOpts {
  envId?: string;
  contact?: 1 | 2 | 3;
  fps?: number;
  /** fixed positions of `@prop[.part]` targets (the harness builds no props) */
  targets?: Record<string, Vec3>;
}

/** Build one or more characters into one mocked context; `step(t)` runs every updater at time t. */
export function buildShot(chars: HarnessCharacter[], o: HarnessOpts = {}) {
  const envId = o.envId ?? 'lab-interior';
  const updaters: Array<(t: number) => void> = [];
  const targets = new Map<string, () => THREE.Vector3>();
  for (const [k, v] of Object.entries(o.targets ?? {})) targets.set(k.replace(/^@/, ''), () => new THREE.Vector3(v[0], v[1], v[2]));
  const mat = () => new THREE.MeshStandardMaterial();
  const cast: Record<string, CharacterDef> = {};
  for (const c of chars) cast[c.placement.cast] = typeof c.character === 'string' ? characters[c.character] : c.character;
  const ctx = {
    scene: new THREE.Scene(),
    payload: { cast, contact: o.contact && o.contact > 1 ? o.contact : undefined, quality: { shadowMapSize: 512 }, fps: o.fps ?? 30 },
    models: new Map(),
    materials: { surface: mat, plain: mat, emissive: mat },
    shadows: <T>(x: T) => x,
    targets,
    envId,
    controls: { get: (_k: string, f = 0) => f },
    onUpdate: (fn: (t: number) => void) => updaters.push(fn),
    anchor(ref: Vec3 | string) {
      if (typeof ref === 'string' && ref.startsWith('@')) {
        const t = targets.get(ref.slice(1));
        if (!t) throw new Error(`harness: unknown target ${ref}`);
        return t();
      }
      const v = resolveAnchor(envId, ref);
      return new THREE.Vector3(v[0], v[1], v[2]);
    },
  };
  const rigs = chars.map((c) => {
    const placement = { holding: 'none', rotationY: 0, ...c.placement } as CharacterPlacement;
    return addCharacter(ctx as never, placement);
  });
  const step = (t: number) => {
    ctx.scene.updateMatrixWorld(true);
    for (const u of updaters) u(t);
    ctx.scene.updateMatrixWorld(true);
  };
  return { rigs, ctx, step };
}

/** One character (the common case). */
export function build(c: HarnessCharacter, o: HarnessOpts = {}) {
  const s = buildShot([c], o);
  return { rig: s.rigs[0], ctx: s.ctx, step: s.step };
}

const r9 = (v: number) => Math.round(v * 1e9) / 1e9 + 0; // + 0: no −0 in the canonical form

/**
 * The state of a rig after a step, as plain numbers: root position and heading, every joint's local position and
 * quaternion, and the published foot contact. Values are rounded to 1e-9 (nanometres, nanoradians) so the record
 * does not depend on the last bit of a transcendental function.
 */
export function rigState(rig: ReturnType<typeof addCharacter>) {
  const q = new THREE.Quaternion();
  const joints: Record<string, number[]> = {};
  for (const j of JOINTS) {
    const o = rig.joints[j];
    q.setFromEuler(o.rotation);
    joints[j] = [o.position.x, o.position.y, o.position.z, q.x, q.y, q.z, q.w].map(r9);
  }
  const p = rig.root.position;
  return { root: [p.x, p.y, p.z, rig.root.rotation.y].map(r9), joints, contact: { ...(rig.root.userData.contact ?? {}) } };
}

export function stateHash(state: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(state)).digest('hex');
}
