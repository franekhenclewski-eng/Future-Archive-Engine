/**
 * Build context passed to every environment, prop and character builder.
 * Owns the control bus (animated parameters), per-frame updaters, anchors,
 * deterministic randomness and shared material/texture caches.
 */
import * as THREE from 'three';
import type { PropPlacement, ShotSpec, Track, Vec3 } from '../../../core/schema.js';
import { prng, sampleTrack } from '../../../core/math.js';
import { environments, resolveAnchor, resolveTarget } from '../library/catalog.js';
import { alongSlope, objectsIn, restingPlace, type SetObject } from '../library/floors.js';
import type { CharacterDef } from '../../character/characters.js';
import type { CharacterPlan } from '../../character/gait/types.js';
import { MaterialLibrary } from './materials.js';
import type { ResolvedLook } from '../../../core/look/index.js';

export interface QualityProfile {
  width: number;
  height: number;
  samples: number;
  shadowMapSize: number;
  textureSize: number;
  particles: number; // multiplier
  /** Ground-truth ambient occlusion pass (GTAO). */
  ao: boolean;
  /** Physical-ish depth of field on shots that ask for it (Bokeh). */
  dof: boolean;
  /** Image-based reflections/ambient from a prefiltered environment probe (PMREM). */
  envMap: boolean;
}

export interface RuntimeShot {
  shot: ShotSpec;
  cast: Record<string, CharacterDef>;
  fps: number;
  seed: number;
  quality: QualityProfile;
  /** cast id → URL of the identity's shared model (cinematic identities; absent = procedural character) */
  models?: Record<string, string>;
  /** raw: no bloom or grade (parity); shadow-plate: raw, and the characters cast shadows but the camera does not
   *  see them (parity plates: frame minus plate = the character alone); matte: object-ID mask of the characters
   *  (white characters, black opaque set, nothing else — runtime/matte.ts) */
  post?: 'full' | 'raw' | 'shadow-plate' | 'matte' | 'ungraded';
  /** look components of the shot (spec `look`, src/core/look); absent = the production look, unchanged */
  look?: ResolvedLook;
  /** locomotion of the shot (render/host buildPayload → character/locomotion-shot.ts planShot): the contact-space
   *  plan 2.0.0 of every character, or legacy 1.0.0 (no plans) for a production pinned in src/core/locomotion-pin.ts */
  locomotion: RuntimeLocomotion;
  /** parity lighting experiments only (src/cli/parity.ts --lighting); never set by a production render */
  experiment?: LightingExperiment;
}

/** The locomotion part of the payload (plans by cast id; plain JSON, `sampleAt` reads them in the browser). */
export interface RuntimeLocomotion {
  version: '2.0.0' | '1.0.0';
  mode: 'plan' | 'legacy';
  plans: Record<string, CharacterPlan>;
}

/** One cause isolated on the Three.js side of a parity lighting experiment (doc 09 §9.2.6). */
export interface LightingExperiment {
  /** Khronos PBR Neutral instead of ACES Filmic: the view transform Cycles can match exactly */
  tone?: 'neutral';
  /** hemisphere lights and the environment probe at 0: the unoccluded fill that Three.js adds everywhere, while in
   *  Cycles the same light arrives as world light and the room's walls and ceiling block it (this also removes
   *  the probe's reflections) */
  noAmbient?: true;
  /** render only one light group: a look rig role (key, fill, rim, …), "set" (the environment's own lights) or
   *  "ambient" (hemisphere lights and the probe) — per-light diagnostics of the look reference suite */
  solo?: string;
  /** hide every additively blended mesh and sprite (the sets' haze cones, glow sprites, shafts): Three.js-only
   *  elements the scene contract does not export, so their share of a renderer difference can be isolated */
  noAdditive?: true;
  /** every point/spot light falls off physically (decay 2), as Cycles' lamps do; set lights use 1.3–1.8 */
  decay2?: true;
  /** no range cut-off (distance 0): Cycles' lamps have none; the contract carries `distance`, the adapter ignores it */
  noCutoff?: true;
  /** multiplier on the atmosphere's Three.js light-shaft strength (calibration of shafts against Cycles in-scatter) */
  shaftScale?: number;
  /** Three.js in-scattering pass at this strength (runtime/inscatter.ts), in place of the profile's `inscatter` */
  inscatter?: number;
  /** with post 'matte': draw the reflective set surfaces white instead of the characters (runtime/matte.ts) */
  matte?: 'reflective';
}

export type Updater = (t: number, ctx: BuildContext) => void;

/** Holds the value of every animatable control for the current frame. */
export class ControlBus {
  private defaults = new Map<string, number>();
  private values = new Map<string, number>();
  constructor(private tracks: Record<string, Track>) {}

  /** Declare a control with its default (usually from the lighting preset). */
  define(name: string, value: number) {
    this.defaults.set(name, value);
    if (!this.values.has(name)) this.values.set(name, value);
  }
  setDefault(name: string, value: number) {
    this.defaults.set(name, value);
  }
  get(name: string, fallback = 0): number {
    return this.values.get(name) ?? this.defaults.get(name) ?? fallback;
  }
  evaluate(t: number) {
    for (const [k, v] of this.defaults) this.values.set(k, v);
    for (const [k, track] of Object.entries(this.tracks)) this.values.set(k, sampleTrack(track, t));
  }
  known(): string[] {
    return [...this.defaults.keys()];
  }
  tracked(): string[] {
    return Object.keys(this.tracks);
  }
}

export class BuildContext {
  readonly scene = new THREE.Scene();
  readonly controls: ControlBus;
  readonly updaters: Updater[] = [];
  readonly materials: MaterialLibrary;
  /** Named points that cameras and characters can target: "@propId", "@propId.core", "@cast", "@cast.head". */
  readonly targets = new Map<string, () => THREE.Vector3>();
  /** cast id → loaded identity model (payload.models), filled by FAE.load before characters are added */
  readonly models = new Map<string, THREE.Group>();
  readonly envId: string;
  readonly rand: () => number;
  readonly renderer: THREE.WebGLRenderer;

  constructor(
    readonly payload: RuntimeShot,
    renderer: THREE.WebGLRenderer,
  ) {
    this.renderer = renderer;
    this.envId = payload.shot.environment.template;
    this.controls = new ControlBus(payload.shot.tracks);
    this.rand = prng(payload.seed);
    this.materials = new MaterialLibrary(payload.seed, payload.quality.textureSize, renderer);
  }

  /**
   * The sets as they were drawn for the productions pinned to legacy locomotion (src/core/locomotion-pin.ts), pixel for
   * pixel: paint and the corridor's grating raised a few millimetres above the floor. Everything else has them flush
   * with it, which is what the floor table says (library/floors.ts). Goes with the pin.
   */
  get pinnedSet(): boolean {
    return this.payload.locomotion?.mode === 'legacy';
  }

  get shot() {
    return this.payload.shot;
  }

  /** Resolve a catalog anchor or explicit coordinates to a Vector3. */
  anchor(ref: Vec3 | string): THREE.Vector3 {
    if (typeof ref === 'string' && ref.startsWith('@')) {
      const fn = this.targets.get(ref.slice(1));
      if (!fn) throw new Error(`Unknown target "${ref}"`);
      return fn();
    }
    const v = resolveAnchor(this.envId, ref as Vec3 | string);
    return new THREE.Vector3(v[0], v[1], v[2]);
  }

  /** Put a prop where the spec places it: on open ground, on the drawn ground and along its slope (library/floors.ts restingPlace). */
  placeProp(obj: THREE.Object3D, p: PropPlacement): void {
    const at = this.anchor(p.at);
    // (a prop at an `@` target stands on something: it is there already)
    const seed = this.pinnedSet || (typeof p.at === 'string' && p.at.startsWith('@')) ? undefined : this.payload.seed;
    const rest = restingPlace(this.envId, at.toArray(), seed);
    obj.position.set(...rest.at);
    obj.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...alongSlope([0, 1, 0], rest.slope)));
    obj.rotateY(p.rotationY);
    obj.scale.setScalar(p.scale);
    this.scene.add(obj);
  }

  onUpdate(fn: Updater) {
    this.updaters.push(fn);
  }

  /** A point of the spec while the set is built, before the props and the characters; null: only the running shot knows it. */
  private placeOf(ref: Vec3 | string): Vec3 | null {
    if (typeof ref !== 'string' || !ref.startsWith('@')) return resolveAnchor(this.envId, ref);
    const target = resolveTarget(this.envId, ref, { props: this.shot.props, cast: this.shot.characters, seed: this.payload.seed });
    return target.kind === 'static' ? target.position : null;
  }

  /** What stands on the floor of the set in this shot (library/floors.ts objectsIn). */
  get objects(): SetObject[] {
    return objectsIn(this.envId, this.shot.characters, (ref) => this.placeOf(ref));
  }

  /** Where the characters of the shot stand and walk (m), a point every half metre; none in a shot without characters. */
  get action(): THREE.Vector3[] {
    return this.shot.characters.flatMap((c) => {
      const path = [c.at, ...c.actions.flatMap((a) => (a.clip === 'walk' ? (a.path ?? []) : []))].flatMap((p) => {
        const at = this.placeOf(p);
        return at ? [new THREE.Vector3(...at)] : [];
      });
      return path.flatMap((p, i) => {
        const from = path[Math.max(0, i - 1)];
        const n = Math.max(1, Math.ceil(from.distanceTo(p) / 0.5));
        return Array.from({ length: i ? n : 1 }, (_, k) => from.clone().lerp(p, (k + 1) / n));
      });
    });
  }

  /**
   * The `n` of a set's equal lamps that carry the shadow maps: those that light the ground the characters stand and walk on
   * most, so that their feet have a shadow to stand on. The first ones in a shot without characters, and in a pinned set.
   */
  shadowCasters(lamps: readonly THREE.SpotLight[], n: number): THREE.SpotLight[] {
    const points = this.pinnedSet ? [] : this.action;
    if (!points.length) return lamps.slice(0, n);
    const lit = (l: THREE.SpotLight) => {
      const axis = l.target.position.clone().sub(l.position).normalize();
      return points.reduce((sum, p) => {
        const ray = p.clone().sub(l.position);
        const d = ray.length();
        const cone = THREE.MathUtils.smoothstep(axis.dot(ray.divideScalar(d)), Math.cos(l.angle), Math.cos(l.angle * (1 - l.penumbra)));
        return sum + (cone * Math.max(0, -ray.y)) / Math.max(0.1, d) ** l.decay;
      }, 0);
    };
    const light = new Map(lamps.map((l) => [l, lit(l)]));
    return [...lamps].sort((a, b) => light.get(b)! - light.get(a)!).slice(0, n);
  }

  get environment() {
    return environments[this.envId];
  }

  /** Mark every mesh under an object as shadow caster/receiver. */
  shadows(obj: THREE.Object3D, cast = true, receive = true) {
    obj.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        o.castShadow = cast;
        o.receiveShadow = receive;
      }
    });
    return obj;
  }
}
