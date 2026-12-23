/**
 * Node harness for the runtime character controller (src/engines/character/runtime/character.ts `addCharacter`):
 * a mocked BuildContext, so every layer of the controller (idle, actions, locomotion, arm IK, look, face) runs exactly
 * as in the browser, without WebGL. Used by the purity, the legacy byte-exact and the locomotion runtime tests.
 *
 * Locomotion: `plan` (default, locomotion 2.0.0) builds every character's plan as planShot does (the same inputs:
 * floor sampler, points, targets, procedural and identity drawers, acting envelope, initial heading), `legacy` is the
 * pinned 1.0.0 controller.
 *
 * `@` targets: the harness builds no props, so a `@prop[.part]` target resolves from `targets` (fixed positions),
 * and a `@cast[.part]` target from another character built in the same harness context (`buildShot`).
 */
import crypto from 'node:crypto';
import * as THREE from 'three';
import type { CharacterPlacement, Vec3 } from '../../src/core/schema.js';
import { hashString } from '../../src/core/math.js';
import { characters, type CharacterDef } from '../../src/engines/character/characters.js';
import { addCharacter } from '../../src/engines/character/runtime/character.js';
import { JOINTS } from '../../src/engines/character/runtime/clips.js';
import { actingEnvelope, castSeed } from '../../src/engines/character/runtime/acting-pelvis.js';
import { floorSampler } from '../../src/engines/character/locomotion-shot.js';
import {
  gaitBody,
  identityGeometry,
  planShotCharacters,
  pointKey,
  proceduralGeometry,
  type CharacterPlan,
  type MeasuredLeg,
  type PlanInput,
  type ResolvedTarget,
  type V3,
} from '../../src/engines/character/gait/index.js';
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
  /** locomotion 2.0.0 (the plan, default) or the pinned legacy 1.0.0 controller */
  locomotion?: 'plan' | 'legacy';
  fps?: number;
  /** fixed positions of `@prop[.part]` targets (the harness builds no props) */
  targets?: Record<string, Vec3>;
  /** plan horizon (s); default: the last action time + 6 s */
  horizon?: number;
  /** measured identity legs by cast id (else the identity drawer is the procedural fallback) */
  measurements?: Record<string, MeasuredLeg>;
  /** the identity model that draws a character, by cast id (helpers/skinned-rig.ts, or a loaded GLB); a function when
   *  more than one rig is built from the options (runRuntime): a rig takes its model over */
  models?: Record<string, THREE.Group | (() => THREE.Group)>;
  /** the shot's seed: a set with open ground has the ground of that seed (floors.ts) */
  seed?: number;
  /** plans built before (harnessPlans of the same characters and options): reused instead of planning again */
  plans?: Record<string, CharacterPlan>;
  /** the spec's `animation.contact` as the payload carried it before locomotion 2.0.0 (the old runtime chose its foot
   *  contact model with it; the current runtime ignores it): lets a regression test run the old code's model 3 */
  contact?: 2 | 3;
}

/** The plans of the harness characters, built from the same inputs as character/locomotion-shot.ts planInputs. */
export function harnessPlans(chars: HarnessCharacter[], o: HarnessOpts = {}): Record<string, CharacterPlan> {
  const envId = o.envId ?? 'lab-interior';
  const castIds = new Set(chars.map((c) => c.placement.cast));
  const place = (ref: Vec3 | string): V3 => {
    if (typeof ref === 'string' && ref.startsWith('@')) {
      const v = o.targets?.[ref] ?? o.targets?.[ref.slice(1)];
      if (!v) throw new Error(`harness: unknown place ${ref}`);
      return [...v] as V3;
    }
    return resolveAnchor(envId, ref) as V3;
  };
  const floor = floorSampler(envId, o.seed);
  const inputs: Array<Omit<PlanInput, 'others'>> = chars.map((c) => {
    const def = typeof c.character === 'string' ? characters[c.character] : c.character;
    const placement = { holding: 'none', rotationY: 0, ...c.placement } as CharacterPlacement;
    const points: Record<string, V3> = {};
    points[pointKey(placement.at as V3 | string)] = place(placement.at);
    for (const a of placement.actions) for (const p of a.path ?? []) points[pointKey(p as V3 | string)] = place(p);
    const targets: Record<string, ResolvedTarget> = {};
    for (const a of placement.actions) {
      if (a.target === undefined) continue;
      const key = pointKey(a.target as V3 | string);
      if (Array.isArray(a.target)) targets[key] = { kind: 'static', position: a.target as V3 };
      else if (a.target.startsWith('@') && castIds.has(a.target.slice(1).split('.')[0])) targets[key] = { kind: 'cast', cast: a.target.slice(1).split('.')[0] };
      else targets[key] = { kind: 'static', position: place(a.target) };
    }
    const procedural = proceduralGeometry({ height: def.height, frame: def.frame, build: def.build, outfitBase: def.outfit.base, kneePads: def.outfit.gear?.includes('knee-pads') });
    const identity = identityGeometry(procedural, o.measurements?.[placement.cast] ?? null);
    const times = placement.actions.flatMap((a) => [a.start, a.end ?? a.start]);
    const horizon = o.horizon ?? Math.max(0, ...times) + 6;
    const walk0 = placement.actions.filter((a) => a.clip === 'walk' && a.path?.length).sort((a, b) => a.start - b.start)[0];
    const at = points[pointKey(placement.at as V3 | string)];
    let initialHeading = placement.rotationY;
    if (walk0 && walk0.start <= 0) {
      const first = points[pointKey(walk0.path![0] as V3 | string)];
      initialHeading = Math.atan2(first[0] - at[0], first[2] - at[2]);
    }
    return {
      envId,
      placement,
      castDef: { id: def.id, height: def.height, gait: def.gait },
      body: gaitBody(def.height, def.gait, procedural.leg),
      drawers: { procedural, identity },
      floor,
      points,
      targets,
      acting: actingEnvelope(placement.actions, horizon, def.height, castSeed(hashString(placement.cast))),
      initialHeading,
      horizon,
    };
  });
  return planShotCharacters(inputs);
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
    payload: {
      cast,
      locomotion: o.locomotion === 'legacy' ? { version: '1.0.0', mode: 'legacy', plans: {} } : { version: '2.0.0', mode: 'plan', plans: o.plans ?? harnessPlans(chars, o) },
      ...(o.contact ? { contact: o.contact } : {}),
      quality: { shadowMapSize: 512 },
      fps: o.fps ?? 30,
    },
    models: new Map(Object.entries(o.models ?? {}).map(([cast, m]) => [cast, typeof m === 'function' ? m() : m])),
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
