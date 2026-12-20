/**
 * Detail plan of a whole shot (Stage III Part V, §3; global stage 4): visibility per frame (cached by content key),
 * relevance from the whole shot (future visibility within the prewarm window, simulation state carried into a later
 * reveal), a detail class per component and frame (dependency.ts) and a deterministic LOD schedule per component
 * (lod.ts).
 *
 * Inputs are plain data (JSON-serialisable): a camera per frame or keyframes, bone frames per frame (or one set), an
 * equipment timeline, occluders with frame ranges, the jaw opening per frame. The plan is a pure function of them.
 *
 * Anti-flicker hold: a component hidden for fewer than the LOD hold frames (between frames where it is drawn, or at
 * the start or end of the shot) is planned as drawn for those frames, with everything drawing needs (its simulation,
 * its render inputs, its source kept loaded), so the render level and the rest of the plan never disagree. Sealed
 * (ComponentVisibility `enclosed`) and absent components are certain, not estimates: they are never held.
 */
import {
  DETAIL_CLASSES,
  DETAIL_COMPONENTS,
  LOD_LEVELS,
  type ComponentPlan,
  type ComponentVisibility,
  type DependencyEdge,
  type DetailCamera,
  type DetailClass,
  type DetailComponent,
  type EquipmentEvent,
  type HairStyle,
  type LodLevel,
  type Occluder,
  type Relevance,
  type RigidFrame,
  type V3,
  type WornItem,
} from './contracts.js';
import { DetailCache, detailKey, type DetailCacheStats } from './cache.js';
import { validateWornItem } from './coverage.js';
import { DEFAULT_DEPENDENCIES, planDetail, SIMULATED_COMPONENTS } from './dependency.js';
import { fillShortRuns, levelForPx, lodSchedule, lodTransitions, resolveLodOptions, type LodFrame, type LodFrameInput, type LodOptions } from './lod.js';
import { BODY_PROXIES, componentVisibility, HEAD_PROXIES, hairProxies, isVisibleState, itemProxies, type DetailProxy } from './visibility.js';

export interface ShotOccluder extends Occluder {
  /** first and last frame it is present (inclusive; default the whole shot) */
  from?: number;
  to?: number;
  /** centre keyframes (linear); `center` is used outside them */
  path?: Array<{ frame: number; center: V3 }>;
}

export interface DetailShot {
  id: string;
  frames: number;
  fps?: number;
  /** a camera for the whole shot, one per frame, or keyframes (position, target and fov interpolated linearly) */
  camera: DetailCamera | DetailCamera[] | { keys: Array<{ frame: number; camera: DetailCamera }> };
  /** bone frames for the whole shot or one set per frame */
  bones: Record<string, RigidFrame> | Array<Record<string, RigidFrame>>;
  /** items worn at frame 0 */
  items?: WornItem[];
  /** changes during the shot (put on, take off, visor, hood) */
  equipment?: EquipmentEvent[];
  hair?: { style: HairStyle } | null;
  occluders?: ShotOccluder[];
  /** jaw opening (degrees): one value or one per frame */
  jaw?: number | number[];
  /** components to plan (default: all that have a proxy) */
  components?: DetailComponent[];
  /** proxies (default: head, hair of the style, body, and the worn items' own) */
  proxies?: DetailProxy[];
  graph?: DependencyEdge[];
  lightDirection?: V3;
  /** relevance the caller knows for the whole shot (a mirror: reflection) */
  relevance?: Partial<Record<DetailComponent, Partial<Relevance>>>;
  options?: {
    /** a component visible within this many frames is prewarmed and retained (default the LOD prewarm window) */
    prewarmFrames?: number;
    /** a hidden simulated component is simulated this many frames before it becomes visible (default 48: 2 s at 24 fps) */
    simWarmupFrames?: number;
    /** hidden components visible later in the shot stay loaded (default true) */
    retainForShot?: boolean;
    lod?: Partial<LodOptions>;
  };
}

/** Relative cost per component-frame by level (illustrative weights: each coarser level ~⅓ of the previous). */
export const RENDER_COST: Readonly<Record<LodLevel, number>> = { L0: 1, L1: 0.35, L2: 0.12, L3: 0.04, off: 0 };
/** Relative cost of one simulated component-frame (same unit). */
export const SIMULATION_COST = 1;

export interface StrategyStats {
  /** component-frames drawn at L0 */
  l0: number;
  /** component-frames drawn at all */
  drawn: number;
  /** simulated component-frames */
  simulationFrames: number;
  /** RENDER_COST · levels + SIMULATION_COST · simulation frames (relative units, not measured time) */
  cost: number;
}

export interface ShotStats {
  frames: number;
  components: number;
  componentFrames: number;
  byClass: Record<DetailClass, number>;
  byLevel: Record<LodLevel, number>;
  /** every component at L0 and every simulation running, every frame */
  fullDetail: StrategyStats;
  /** screen-size LOD for everything inside the frustum, simulations always on (no occlusion awareness) */
  reduced: StrategyStats;
  /** this plan */
  plan: StrategyStats;
  workAvoided: { l0ComponentFrames: number; simulationFramesSkipped: number; costShare: number };
  lod: { transitions: number; maxStep: number; prewarmFrames: number };
  cache: DetailCacheStats;
}

export interface ShotPlan {
  id: string;
  frames: number;
  components: DetailComponent[];
  /** plans[frame][i] for components[i] */
  plans: ComponentPlan[][];
  /** visibility[frame][i] (relevance.future set from the shot) */
  visibility: ComponentVisibility[][];
  lod: Partial<Record<DetailComponent, LodFrame[]>>;
  stats: ShotStats;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerp3 = (a: V3, b: V3, t: number): V3 => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

/** The camera of a frame. */
export function cameraAt(shot: DetailShot, f: number): DetailCamera {
  const c = shot.camera;
  if (Array.isArray(c)) {
    if (c.length !== shot.frames) throw new Error(`shot ${shot.id}: ${c.length} cameras for ${shot.frames} frames`);
    return c[f];
  }
  if ('keys' in c) {
    const keys = [...c.keys].sort((a, b) => a.frame - b.frame);
    if (!keys.length) throw new Error(`shot ${shot.id}: no camera keys`);
    if (f <= keys[0].frame) return keys[0].camera;
    const last = keys[keys.length - 1];
    if (f >= last.frame) return last.camera;
    const i = keys.findIndex((k) => k.frame > f);
    const a = keys[i - 1];
    const b = keys[i];
    const t = (f - a.frame) / (b.frame - a.frame);
    return {
      position: lerp3(a.camera.position, b.camera.position, t),
      target: lerp3(a.camera.target, b.camera.target, t),
      fovYDeg: lerp(a.camera.fovYDeg, b.camera.fovYDeg, t),
      width: a.camera.width,
      height: a.camera.height,
    };
  }
  return c;
}

export function bonesAt(shot: DetailShot, f: number): Record<string, RigidFrame> {
  if (Array.isArray(shot.bones)) {
    if (shot.bones.length !== shot.frames) throw new Error(`shot ${shot.id}: ${shot.bones.length} bone sets for ${shot.frames} frames`);
    return shot.bones[f];
  }
  return shot.bones;
}

/** Items worn at a frame: the initial items with every event at or before the frame applied in order. */
export function itemsAt(shot: DetailShot, f: number): WornItem[] {
  let items = [...(shot.items ?? [])];
  const events = [...(shot.equipment ?? [])].map((e, i) => ({ e, i })).sort((a, b) => a.e.frame - b.e.frame || a.i - b.i);
  for (const { e } of events) {
    if (e.frame > f) break;
    const idx = items.findIndex((x) => x.id === e.id);
    if (e.item === null) {
      if (idx < 0) throw new Error(`shot ${shot.id}: frame ${e.frame} removes ${e.id}, which is not worn`);
      items.splice(idx, 1);
    } else if (idx >= 0) items[idx] = e.item;
    else items = [...items, e.item];
  }
  return items;
}

export function occludersAt(shot: DetailShot, f: number): Occluder[] {
  const out: Occluder[] = [];
  for (const o of shot.occluders ?? []) {
    if ((o.from !== undefined && f < o.from) || (o.to !== undefined && f > o.to)) continue;
    let center = o.center;
    if (o.path?.length) {
      const p = [...o.path].sort((a, b) => a.frame - b.frame);
      if (f <= p[0].frame) center = p[0].center;
      else if (f >= p[p.length - 1].frame) center = p[p.length - 1].center;
      else {
        const i = p.findIndex((k) => k.frame > f);
        center = lerp3(p[i - 1].center, p[i].center, (f - p[i - 1].frame) / (p[i].frame - p[i - 1].frame));
      }
    }
    out.push({ id: o.id, center, radius: o.radius, transmission: o.transmission });
  }
  return out;
}

/** The jaw opening of a frame (degrees). A per-frame array must have one finite value per frame. */
export function jawAt(shot: DetailShot, f: number): number {
  if (Array.isArray(shot.jaw)) {
    if (shot.jaw.length !== shot.frames) throw new Error(`shot ${shot.id}: ${shot.jaw.length} jaw values for ${shot.frames} frames`);
    const j = shot.jaw[f];
    if (typeof j !== 'number' || !Number.isFinite(j)) throw new Error(`shot ${shot.id}: jaw at frame ${f} is ${j} (finite degrees)`);
    return j;
  }
  const j = shot.jaw ?? 0;
  if (typeof j !== 'number' || !Number.isFinite(j)) throw new Error(`shot ${shot.id}: jaw ${j} (finite degrees)`);
  return j;
}

function proxiesFor(shot: DetailShot, items: readonly WornItem[]): DetailProxy[] {
  if (shot.proxies) return [...shot.proxies, ...itemProxies(items)];
  return [...HEAD_PROXIES, ...(shot.hair ? hairProxies(shot.hair.style) : []), ...BODY_PROXIES, ...itemProxies(items)];
}

function bonesUsed(proxies: readonly DetailProxy[]): string[] {
  const s = new Set<string>(['head', 'eye.L']);
  for (const p of proxies) {
    s.add(p.bone);
    if (p.facingBone) s.add(p.facingBone);
    if (p.fallback) s.add(p.fallback.bone);
  }
  return [...s].sort();
}

/** Visibility of a component that has no proxy at a frame (its item is not worn then). */
function absent(component: DetailComponent): ComponentVisibility {
  return {
    component,
    state: 'off-screen',
    visibleFraction: 0,
    screenPx: 0,
    transmission: 1,
    relevance: { shadow: false, reflection: false, simulation: false, future: false },
    reasons: ['not present at this frame (not worn)'],
  };
}

const emptyCounts = <K extends string>(keys: readonly K[]): Record<K, number> => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;

/** Plan a shot. The cache (optional, shared across shots) holds per-frame visibility by content key. */
export function planShot(shot: DetailShot, cache: DetailCache<ComponentVisibility[]> = new DetailCache()): ShotPlan {
  if (!Number.isInteger(shot.frames) || shot.frames < 1) throw new Error(`shot ${shot.id}: frames must be a positive integer`);
  for (const it of shot.items ?? []) validateWornItem(it);
  for (const ev of shot.equipment ?? []) {
    if (ev.item) validateWornItem(ev.item);
    if (!Number.isInteger(ev.frame) || ev.frame < 0 || ev.frame >= shot.frames) throw new Error(`shot ${shot.id}: equipment event at frame ${ev.frame} outside 0..${shot.frames - 1}`);
  }
  const graph = shot.graph ?? DEFAULT_DEPENDENCIES;
  const lodOpts = resolveLodOptions(shot.options?.lod ?? {});
  const W = shot.options?.prewarmFrames ?? lodOpts.prewarmFrames;
  const warm = shot.options?.simWarmupFrames ?? 48;
  const retainForShot = shot.options?.retainForShot ?? true;
  for (const [k, v] of [
    ['prewarmFrames', W],
    ['simWarmupFrames', warm],
  ] as const)
    if (!Number.isInteger(v) || v < 0) throw new Error(`shot ${shot.id}: options.${k} ${v} (integer ≥ 0)`);
  if (typeof retainForShot !== 'boolean') throw new Error(`shot ${shot.id}: options.retainForShot must be a boolean`);
  for (let f = 0; f < shot.frames; f++) jawAt(shot, f);
  const before = cache.stats();

  // 1. visibility per frame (cached; relevance.future is set afterwards, on copies)
  const raw: ComponentVisibility[][] = [];
  for (let f = 0; f < shot.frames; f++) {
    const items = itemsAt(shot, f);
    const proxies = proxiesFor(shot, items);
    const bones = bonesAt(shot, f);
    const usedBones = Object.fromEntries(
      bonesUsed(proxies)
        .filter((b) => bones[b])
        .map((b) => [b, bones[b]]),
    );
    const input = {
      camera: cameraAt(shot, f),
      bones: usedBones,
      proxies,
      items,
      hair: shot.hair ?? null,
      occluders: occludersAt(shot, f),
      jawDeg: jawAt(shot, f),
      ...(shot.components ? { components: shot.components } : {}),
      ...(shot.relevance ? { relevance: shot.relevance } : {}),
      ...(shot.lightDirection ? { lightDirection: shot.lightDirection } : {}),
    };
    const key = detailKey({ kind: 'visibility', inputs: input });
    raw.push(cache.getOrCompute(key, () => componentVisibility(input)));
  }
  const components = DETAIL_COMPONENTS.filter((c) => raw.some((fr) => fr.some((v) => v.component === c)));
  // every frame lists every component of the shot, in `components` order: an item not worn at a frame (put on or
  // taken off during the shot) has no proxy there and is reported as not present (off-screen, nothing to draw)
  const notWorn = new Set<string>();
  for (let f = 0; f < shot.frames; f++) {
    if (raw[f].length === components.length) continue;
    const have = new Map(raw[f].map((v) => [v.component, v]));
    for (const c of components) if (!have.has(c)) notWorn.add(`${f}:${c}`);
    raw[f] = components.map((c) => have.get(c) ?? absent(c));
  }
  const at = (f: number, c: DetailComponent) => raw[f].find((v) => v.component === c)!;
  // planning visibility: the anti-flicker hold (fillShortRuns with the LOD hold) applied to drawn / not drawn; a held
  // frame takes the state of the drawn frame it is held from, keeps its own screen size and says why
  const planVis: ComponentVisibility[][] = raw.map((fr) => [...fr]);
  const heldWhy = new Map<string, string>();
  for (const c of components) {
    const seq = raw.map((_, f) => ({ f, drawn: isVisibleState(at(f, c).state) }));
    const hard = raw.map((_, f) => notWorn.has(`${f}:${c}`) || at(f, c).enclosed === true);
    const filled = fillShortRuns(seq, hard, lodOpts.holdFrames, (x) => (x.drawn ? 0 : 1));
    for (let f = 0; f < shot.frames; f++) {
      if (seq[f].drawn || !filled[f].drawn) continue;
      const v = at(f, c);
      const src = at(filled[f].f, c);
      const i = planVis[f].findIndex((x) => x.component === c);
      const why = `held as ${src.state} (frame ${filled[f].f}): measured ${v.state}, hidden for fewer than ${lodOpts.holdFrames} frames (no flicker)`;
      heldWhy.set(`${f}:${c}`, why);
      planVis[f][i] = { ...v, state: src.state, visibleFraction: src.visibleFraction, transmission: src.transmission, reasons: [...v.reasons, why] };
    }
  }
  const pat = (f: number, c: DetailComponent) => planVis[f].find((v) => v.component === c)!;
  const visibleAt = new Map(components.map((c) => [c, planVis.map((_, f) => isVisibleState(pat(f, c).state))]));
  // next frame (≥ f) at which each component is visible, from the end
  const nextVisible = new Map<DetailComponent, number[]>();
  for (const c of components) {
    const v = visibleAt.get(c)!;
    const nx = new Array<number>(shot.frames);
    let next = Infinity;
    for (let f = shot.frames - 1; f >= 0; f--) {
      if (v[f]) next = f;
      nx[f] = next;
    }
    nextVisible.set(c, nx);
  }

  // 2. relevance from the whole shot, plan per frame (on the planning visibility; the reported visibility is the
  //    measured one, with the same future relevance)
  const visibility: ComponentVisibility[][] = [];
  const planning: ComponentVisibility[][] = [];
  const provisional: ComponentPlan[][] = [];
  const withFuture = (f: number) => (v: ComponentVisibility, planned: ComponentVisibility) => {
    const nx = nextVisible.get(v.component)!;
    const later = f + 1 < shot.frames ? nx[f + 1] : Infinity;
    const future = !isVisibleState(planned.state) && later - f <= W;
    return { ...v, relevance: { ...v.relevance, future }, reasons: future ? [...v.reasons, `visible again at frame ${later}`] : [...v.reasons] };
  };
  for (let f = 0; f < shot.frames; f++) {
    const frameVis = planVis[f].map((v) => withFuture(f)(v, v));
    visibility.push(raw[f].map((v) => withFuture(f)(v, pat(f, v.component))));
    planning.push(frameVis);
    const simulate: DetailComponent[] = [];
    const retain: DetailComponent[] = [];
    for (const v of frameVis) {
      if (isVisibleState(v.state)) continue;
      const nx = nextVisible.get(v.component)!;
      const later = f + 1 < shot.frames ? nx[f + 1] : Infinity;
      if (later === Infinity) continue;
      if (SIMULATED_COMPONENTS.includes(v.component) && later - f <= warm) simulate.push(v.component);
      if (retainForShot) retain.push(v.component);
    }
    // an item not worn at this frame takes no part in the dependency graph (it casts no shadow and is no collider);
    // it is kept loaded only when it is worn and visible later in the shot
    const planned = planDetail(
      frameVis.filter((v) => !notWorn.has(`${f}:${v.component}`)),
      graph,
      { simulate, retain },
    );
    provisional.push(
      frameVis.map((v) => {
        const p = planned.find((x) => x.component === v.component);
        const held = heldWhy.get(`${f}:${v.component}`);
        if (p) return held ? { ...p, reasons: [...p.reasons, held] } : p;
        const keep = retain.includes(v.component);
        return {
          component: v.component,
          class: keep ? 'retained-source' : 'hidden-unnecessary',
          render: 'off',
          simulate: false,
          collision: false,
          retain: keep,
          blend: 1,
          prewarm: v.relevance.future,
          reasons: [...v.reasons, ...(keep ? ['worn and visible later in the shot'] : [])],
        };
      }),
    );
  }

  // 3. LOD per component over the shot; final plans
  const lod: Partial<Record<DetailComponent, LodFrame[]>> = {};
  for (const c of components) {
    const inputs: LodFrameInput[] = planning.map((fr, f) => {
      const v = fr.find((x) => x.component === c)!;
      const p = provisional[f].find((x) => x.component === c);
      return {
        screenPx: v.screenPx,
        state: v.state,
        relevance: v.relevance,
        proxy: p?.class === 'low-detail-proxy' && p.render !== 'off',
        ...(notWorn.has(`${f}:${c}`) ? { absent: true } : {}),
        ...(v.enclosed ? { sealed: true } : {}),
      };
    });
    lod[c] = lodSchedule(c, inputs, lodOpts);
  }
  const plans: ComponentPlan[][] = provisional.map((fr, f) =>
    fr.map((p) => {
      const l = lod[p.component]![f];
      const reasons = [...p.reasons];
      // drawn frames were already held in the planning visibility; what the LOD hold adds here is a low-detail proxy
      // kept through a gap shorter than the hold (shadow or reflection relevance that flickers)
      const proxyHeld = l.level !== 'off' && p.render === 'off';
      if (proxyHeld) reasons.push(`proxy kept at ${l.level}: not needed for fewer than ${lodOpts.holdFrames} frames (no flicker)`);
      if (p.class === 'render-visible' && l.level !== p.render) reasons.push(`level ${l.level} (screen size alone: ${p.render}; hysteresis, hold or crossfade)`);
      const cls: DetailClass = proxyHeld && p.class === 'hidden-unnecessary' ? 'low-detail-proxy' : p.class;
      return { ...p, class: cls, render: l.level, blend: l.blend, prewarm: l.prewarm || p.prewarm, reasons };
    }),
  );

  // 4. stats
  const byClass = emptyCounts(DETAIL_CLASSES);
  const byLevel = emptyCounts(LOD_LEVELS);
  const plan: StrategyStats = { l0: 0, drawn: 0, simulationFrames: 0, cost: 0 };
  const full: StrategyStats = { l0: 0, drawn: 0, simulationFrames: 0, cost: 0 };
  const reduced: StrategyStats = { l0: 0, drawn: 0, simulationFrames: 0, cost: 0 };
  const simulated = components.filter((c) => SIMULATED_COMPONENTS.includes(c));
  for (let f = 0; f < shot.frames; f++) {
    for (const p of plans[f]) {
      byClass[p.class]++;
      byLevel[p.render]++;
      if (p.render !== 'off') plan.drawn++;
      if (p.render === 'L0') plan.l0++;
      plan.cost += RENDER_COST[p.render];
      if (p.simulate) {
        plan.simulationFrames++;
        plan.cost += SIMULATION_COST;
      }
    }
    for (const v of visibility[f]) {
      if (notWorn.has(`${f}:${v.component}`)) continue; // no item to draw in any strategy
      full.l0++;
      full.drawn++;
      full.cost += RENDER_COST.L0;
      const lvl: LodLevel = v.state === 'off-screen' ? 'off' : levelForPx(v.component, v.screenPx);
      if (lvl !== 'off') reduced.drawn++;
      if (lvl === 'L0') reduced.l0++;
      reduced.cost += RENDER_COST[lvl];
    }
    // only what is worn at this frame has a simulation to run (before review an item put on or taken off mid-shot was
    // counted on every frame, which overstated the work the plan avoids)
    const sims = simulated.filter((c) => !notWorn.has(`${f}:${c}`)).length;
    full.simulationFrames += sims;
    full.cost += sims * SIMULATION_COST;
    reduced.simulationFrames += sims;
    reduced.cost += sims * SIMULATION_COST;
  }
  let transitions = 0;
  let maxStep = 0;
  let prewarmFrames = 0;
  for (const c of components) {
    const t = lodTransitions(lod[c]!);
    transitions += t.changes;
    maxStep = Math.max(maxStep, t.maxStep);
    prewarmFrames += t.prewarmFrames;
  }
  const after = cache.stats();
  const cacheStats: DetailCacheStats = {
    hits: after.hits - before.hits,
    misses: after.misses - before.misses,
    evaluationsAvoided: after.evaluationsAvoided - before.evaluationsAvoided,
    msAvoided: after.msAvoided - before.msAvoided,
    entries: after.entries,
    invalidations: after.invalidations - before.invalidations,
    evictions: after.evictions - before.evictions,
  };
  return {
    id: shot.id,
    frames: shot.frames,
    components,
    plans,
    visibility,
    lod,
    stats: {
      frames: shot.frames,
      components: components.length,
      componentFrames: shot.frames * components.length,
      byClass,
      byLevel,
      fullDetail: full,
      reduced,
      plan,
      workAvoided: { l0ComponentFrames: full.l0 - plan.l0, simulationFramesSkipped: full.simulationFrames - plan.simulationFrames, costShare: full.cost ? 1 - plan.cost / full.cost : 0 },
      lod: { transitions, maxStep, prewarmFrames },
      cache: cacheStats,
    },
  };
}

/** The deterministic part of a plan (no cache statistics, whose timings vary between runs). */
export function planDigest(p: ShotPlan): Omit<ShotPlan, 'stats'> & { stats: Omit<ShotStats, 'cache'> } {
  const { cache: _c, ...stats } = p.stats;
  return { ...p, stats };
}
