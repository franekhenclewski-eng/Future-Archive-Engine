/**
 * Browser entry point of the 3D runtime. Exposes window.FAE for the Node
 * host (src/engines/render/host/render-shot.ts):
 *
 *   await FAE.load(payload)   → builds the shot scene, returns diagnostics
 *   FAE.render(frame)         → renders one frame, returns PNG data URL
 *
 * No requestAnimationFrame loop: the host drives time explicitly, so every
 * frame is reproducible and rendering speed never affects motion.
 */
import * as THREE from 'three';
import { BuildContext, type RuntimeShot } from './context.js';
import { buildLab } from './environments/lab.js';
import { buildExterior } from './environments/exterior.js';
import { buildBiotech } from './environments/biotech.js';
import { buildControlCenter } from './environments/control.js';
import { buildCorridor } from './environments/corridor.js';
import { buildObservatory } from './environments/observatory.js';
import { buildPlatform } from './environments/platform.js';
import { buildArray } from './environments/array.js';
import { propBuilders } from './props.js';
import { addCharacter } from '../../character/runtime/character.js';
import { loadIdentityModel, type PoseSnapshot, type SkinnedIdentity } from '../../character/runtime/skinned.js';
import { createCameraRig, type CameraRigRuntime } from './camera.js';
import { createPost, type PostChain } from './post.js';
import { dofAperture, defaultFStop } from './optics.js';
import { createEnvironmentProbe, type EnvironmentProbe } from './probe.js';
import { inscatterOptions } from './inscatter.js';
import { prng } from '../../../core/math.js';
import { lookPost } from '../../../core/look/grade.js';
import { POST_CONTROLS } from '../library/catalog.js';
import { sampleFrame, exportSet, type DescribeState } from './describe.js';
import type { FootContactSample } from '../../character/contact-metrics.js';
import { footSamplesOf } from './feet.js';
import type { GripSample } from '../../character/grip-measure.js';
import { hideFromCamera } from './shadow-plate.js';
import { renderMatte } from './matte.js';
import { applyLook, toneMappingOf, type AppliedLook } from './look.js';

const ENVIRONMENTS: Record<string, (ctx: BuildContext) => void> = {
  'lab-interior': buildLab,
  'station-exterior': buildExterior,
  'biotech-lab': buildBiotech,
  'control-center': buildControlCenter,
  'service-corridor': buildCorridor,
  observatory: buildObservatory,
  'research-platform': buildPlatform,
  'array-exterior': buildArray,
};

interface LoadedShot {
  probe: EnvironmentProbe | null;
  hemis: THREE.HemisphereLight[];
  /** parity experiment: hemisphere lights and probe held at 0 */
  noAmbient: boolean;
  focus: (() => number) | null;
  fStop: number;
  ctx: BuildContext;
  lights: THREE.Light[];
  rig: CameraRigRuntime;
  post: PostChain;
  fps: number;
  /** parity matte mode: the character root objects (runtime/matte.ts) */
  matte: Set<THREE.Object3D> | null;
  matteMode: 'characters' | 'reflective';
  /** the shot's look (spec `look`), null without one */
  look: AppliedLook | null;
  /** exposure multiplier of the look's grade (2^exposureBias), 1 without one */
  exposureBias: number;
  /** per-light diagnostics: only this light group renders (experiment.solo) */
  solo: string | null;
  /** experiment: additive meshes and sprites hidden */
  noAdditive: boolean;
  /** diagnostics: physical falloff / no range cut-off on every point and spot light (LightingExperiment) */
  decay2: boolean;
  noCutoff: boolean;
}

let renderer: THREE.WebGLRenderer | null = null;
let current: LoadedShot | null = null;
const errors: string[] = [];
window.addEventListener('error', (e) => errors.push(String(e.message)));

const FONT_FILES: Array<[string, string, string]> = [
  ['JetBrains Mono', './JetBrainsMono-Regular.ttf', '400'],
  ['JetBrains Mono', './JetBrainsMono-Bold.ttf', '700'],
  ['Inter', './Inter-SemiBold.otf', '600'],
];
let fontsAdded = false;

async function ensureFonts() {
  if (!fontsAdded) {
    for (const [family, url, weight] of FONT_FILES) document.fonts.add(new FontFace(family, `url(${url})`, { weight }));
    fontsAdded = true;
  }
  await Promise.all([document.fonts.load('bold 40px "JetBrains Mono"'), document.fonts.load('40px "JetBrains Mono"'), document.fonts.load('600 40px "Inter"')]);
}

function ensureRenderer(w: number, h: number) {
  if (renderer && renderer.domElement.width === w && renderer.domElement.height === h) return renderer;
  renderer?.dispose();
  renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  document.body.innerHTML = '';
  document.body.appendChild(renderer.domElement);
  return renderer;
}

function disposeScene(scene: THREE.Scene) {
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose?.();
    const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
    mats.forEach((mat) => {
      Object.values(mat).forEach((v) => (v as THREE.Texture)?.isTexture && (v as THREE.Texture).dispose());
      mat.dispose();
    });
  });
}

async function load(payload: RuntimeShot) {
  await ensureFonts();
  const { width, height, samples } = payload.quality;
  const r = ensureRenderer(width, height);
  r.toneMapping = payload.experiment?.tone === 'neutral' ? THREE.NeutralToneMapping : (toneMappingOf(payload.look) ?? THREE.ACESFilmicToneMapping);
  if (current) {
    disposeScene(current.ctx.scene);
    current.ctx.materials.dispose();
    current.post.dispose();
    current.probe?.dispose();
    current = null;
  }
  // Third-party passes (e.g. GTAO's denoise noise) call Math.random(): make it a seeded PRNG so every
  // frame stays reproducible.
  Math.random = prng(payload.seed * 7 + 13);
  const ctx = new BuildContext(payload, r);
  const shot = payload.shot;
  for (const k of Object.keys(POST_CONTROLS)) ctx.controls.define(`post.${k}`, k === 'exposure' ? 1 : 0);
  const env = ENVIRONMENTS[shot.environment.template];
  if (!env) throw new Error(`Unknown environment ${shot.environment.template}`);
  env(ctx);
  for (const p of shot.props) {
    const build = propBuilders[p.asset];
    if (!build) throw new Error(`Unknown prop asset ${p.asset}`);
    const obj = build(ctx, p);
    const at = ctx.anchor(p.at);
    obj.position.copy(at);
    obj.rotation.y = p.rotationY;
    obj.scale.setScalar(p.scale);
    ctx.scene.add(obj);
  }
  for (const c of shot.characters) {
    const url = payload.models?.[c.cast];
    if (url && !ctx.models.has(c.cast)) ctx.models.set(c.cast, await loadIdentityModel(url));
  }
  const beforeCharacters = new Set(ctx.scene.children);
  for (const c of shot.characters) {
    ctx.controls.define(`${c.cast}.flashlight`, 1);
    addCharacter(ctx, c);
  }
  if (payload.post === 'shadow-plate') hideFromCamera(ctx.scene, beforeCharacters);
  const matte = payload.post === 'matte' ? new Set(ctx.scene.children.filter((o) => !beforeCharacters.has(o))) : null;
  const duration = shot.duration;
  const rig = createCameraRig(ctx, shot.camera, width / height, duration);
  ctx.scene.add(rig.camera);
  let look: AppliedLook | null = null;
  const lk = payload.look;
  if (lk) {
    // the rig is placed from the camera at the start of the shot (updaters are pure functions of time)
    ctx.controls.evaluate(0);
    ctx.scene.updateMatrixWorld(true);
    for (const u of ctx.updaters) u(0, ctx);
    ctx.scene.updateMatrixWorld(true);
    rig.update(0);
    look = applyLook(ctx, lk, rig.camera.getWorldPosition(new THREE.Vector3()));
  }
  const lens = lk?.camera;
  const gradeSpec = lookPost(lk);
  const post = createPost(r, width, height, samples, ctx.scene, rig.camera, {
    ao: payload.quality.ao,
    dof: payload.quality.dof,
    raw: payload.post === 'raw' || payload.post === 'shadow-plate' || payload.post === 'matte',
    ungraded: payload.post === 'ungraded',
    ...(gradeSpec ? { grade: gradeSpec } : {}),
    ...inscatterOptions(lk, payload.experiment?.inscatter),
    ...(lk?.bloomClamp ? { bloomCeiling: lk.bloomClamp.ceiling } : {}),
  });
  const probe = payload.quality.envMap ? createEnvironmentProbe(r, ctx, lk?.probeCap ?? 'occluded') : null;
  const lights: THREE.Light[] = [];
  const hemis: THREE.HemisphereLight[] = [];
  ctx.scene.traverse((o) => {
    if ((o as THREE.HemisphereLight).isHemisphereLight) hemis.push(o as THREE.HemisphereLight);
    else if ((o as THREE.Light).isLight) lights.push(o as THREE.Light);
  });
  // depth of field: explicit, or automatic on close sizes (documentary lenses wide open in low light)
  const cam = shot.camera;
  const closeSizes = ['extreme-close', 'close', 'medium-close'];
  const dofOn = cam.dof === 'on' || (cam.dof === 'auto' && (cam.fStop !== undefined || closeSizes.includes(cam.size)));
  let focus: (() => number) | null = null;
  if (dofOn) {
    const ref = cam.focus ?? (cam.rig.type === 'static' ? cam.rig.target : cam.rig.type === 'dolly' || cam.rig.type === 'crane' ? cam.rig.to.target : null);
    focus = () => {
      const p = ref ? ctx.anchor(ref) : rig.camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(2).add(rig.camera.position);
      return rig.camera.position.distanceTo(p);
    };
  }
  // a camera profile's sensor: the spec lens is a full-frame (36 mm vertical) equivalent, so a smaller sensor at the
  // same field of view has a shorter real focal length and deeper focus — expressed as the equivalent f-stop
  const fStop = (cam.fStop ?? lens?.fStop ?? defaultFStop(cam.size)) * (lens ? 36 / Math.max(...lens.sensor) : 1);
  const exposureBias = 2 ** (lk?.grade?.exposureBias ?? 0);
  current = {
    ctx,
    rig,
    post,
    fps: payload.fps,
    lights,
    probe,
    hemis,
    noAmbient: !!payload.experiment?.noAmbient,
    focus,
    fStop,
    matte,
    matteMode: payload.experiment?.matte === 'reflective' ? 'reflective' : 'characters',
    look,
    exposureBias,
    solo: payload.experiment?.solo ?? null,
    noAdditive: !!payload.experiment?.noAdditive,
    decay2: !!payload.experiment?.decay2,
    noCutoff: !!payload.experiment?.noCutoff,
  };
  // evaluate once so shaders compile with real light counts
  step(0);
  r.compile(ctx.scene, rig.camera);
  const unknownTracks = ctx.controls.tracked().filter((k) => !ctx.controls.known().includes(k));
  // scene statistics (renderer.info is only filled after a render, so count the scene graph instead)
  let meshes = 0;
  let triangles = 0;
  ctx.scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.visible) return;
    meshes++;
    const g = m.geometry;
    const n = g.index ? g.index.count : (g.attributes.position?.count ?? 0);
    triangles += Math.floor(n / 3) * ((m as THREE.InstancedMesh).isInstancedMesh ? (m as THREE.InstancedMesh).count : 1);
  });
  return {
    ok: true,
    controls: ctx.controls.known(),
    unknownTracks,
    drawCalls: meshes,
    triangles,
    lights: lights.length,
    errors: [...errors],
  };
}

function step(t: number) {
  if (!current) throw new Error('No shot loaded');
  const { ctx, rig } = current;
  ctx.controls.evaluate(t);
  // characters/props first (camera may target them), then camera
  ctx.scene.updateMatrixWorld(true);
  for (const u of ctx.updaters) u(t, ctx);
  current.look?.update(t);
  if (current.noAmbient) for (const h of current.hemis) h.intensity = 0;
  if (current.noAdditive)
    current.ctx.scene.traverse((o) => {
      const mat = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (((o as THREE.Mesh).isMesh || (o as THREE.Sprite).isSprite) && mat && (Array.isArray(mat) ? mat : [mat]).some((m) => m.blending === THREE.AdditiveBlending)) o.visible = false;
    });
  if (current.decay2 || current.noCutoff)
    for (const l of current.lights) {
      const p = l as THREE.PointLight | THREE.SpotLight;
      if (!(p as THREE.PointLight).isPointLight && !(p as THREE.SpotLight).isSpotLight) continue;
      if (current.decay2) p.decay = 2;
      if (current.noCutoff) p.distance = 0;
    }
  if (current.solo !== null) {
    const solo = current.solo;
    for (const l of current.lights) if ((l.userData.lightGroup ?? 'set') !== solo) l.intensity = 0;
    if (solo !== 'ambient') for (const h of current.hemis) h.intensity = 0;
  }
  // Lights at zero intensity are removed from shading and shadow passes (big win on CPU rendering).
  for (const l of current.lights) l.visible = l.intensity > 1e-3;
  ctx.scene.updateMatrixWorld(true);
  rig.update(t);
  // image-based light follows the set's ambient level (hemisphere lights are driven by each set's controls)
  if (current.probe)
    current.probe.setLevel(
      current.hemis.reduce((a, h) => a + h.intensity, 0),
      current.look?.occlusion ?? 1,
    );
  if (current.focus) current.post.setFocus(current.focus(), dofAperture(ctx.shot.camera.lens, current.fStop, current.focus()));
}

function render(frame: number): string {
  if (!current || !renderer) throw new Error('No shot loaded');
  const t = frame / current.fps;
  step(t);
  const c = current.ctx.controls;
  renderer.toneMappingExposure = current.ctx.shot.lighting.exposure * c.get('post.exposure', 1) * current.exposureBias;
  if (current.matte) {
    renderMatte(renderer, current.ctx.scene, current.rig.camera, current.matte, current.matteMode);
    return renderer.domElement.toDataURL('image/png');
  }
  current.post.render(frame, { flash: c.get('post.flash'), glitch: c.get('post.glitch'), fade: c.get('post.fade') });
  return renderer.domElement.toDataURL('image/png');
}

/** Screen-space facts about one character at one frame (QC: framing, occlusion). */
export interface CharacterView {
  cast: string;
  /** head / chest / feet inside the frame (and in front of the camera) */
  head: boolean;
  chest: boolean;
  feet: boolean;
  /** the line of sight to the head is blocked by another object */
  headOccluded: boolean;
  /** projected head-to-feet height as a fraction of the frame height */
  height: number;
  /** projected head position, NDC (-1..1) */
  headNdc: [number, number];
}

const isOwnedBy = (o: THREE.Object3D | null, cast: string): boolean => {
  for (let p = o; p; p = p.parent) if (p.userData?.cast === cast) return true;
  return false;
};

/**
 * Inspect frame `frame` without rendering it: where every character of the shot lands in the frame and whether
 * its head is hidden behind something. The host calls this only after all frames of a shot were rendered, so it
 * can never change the pictures.
 */
function inspect(frame: number): CharacterView[] {
  if (!current) throw new Error('No shot loaded');
  step(frame / current.fps);
  const cam = current.rig.camera;
  cam.updateMatrixWorld(true);
  const ray = new THREE.Raycaster();
  ray.camera = cam; // sprites (labels, glows) need it
  const views: CharacterView[] = [];
  for (const c of current.ctx.shot.characters) {
    const get = (k: string) => current!.ctx.targets.get(k)?.();
    const head = get(`${c.cast}.head`);
    const chest = get(c.cast);
    const feet = get(`${c.cast}.feet`);
    if (!head || !chest || !feet) continue;
    const ndc = (p: THREE.Vector3) => {
      const inFront = p.clone().applyMatrix4(cam.matrixWorldInverse).z < -0.05;
      const n = p.clone().project(cam);
      return { n, in: inFront && Math.abs(n.x) <= 1 && Math.abs(n.y) <= 1 };
    };
    const h = ndc(head);
    const ch = ndc(chest);
    const f = ndc(feet);
    let headOccluded = false;
    if (h.in) {
      const origin = cam.getWorldPosition(new THREE.Vector3());
      const dir = head.clone().sub(origin);
      const dist = dir.length();
      ray.set(origin, dir.normalize());
      ray.far = dist + 0.2;
      for (const hit of ray.intersectObjects(current.ctx.scene.children, true)) {
        const m = hit.object as THREE.Mesh;
        if (!m.isMesh || !m.visible) continue;
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        if (mats.every((x) => x.transparent && (x.opacity < 0.6 || !x.depthWrite))) continue;
        if (isOwnedBy(m, c.cast)) break;
        if (hit.distance < dist - 0.2) headOccluded = true;
        break;
      }
    }
    views.push({
      cast: c.cast,
      head: h.in,
      chest: ch.in,
      feet: f.in,
      headOccluded,
      height: Math.abs(h.n.y - f.n.y) / 2,
      headNdc: [Number(h.n.x.toFixed(3)), Number(h.n.y.toFixed(3))],
    });
  }
  return views;
}

function describeState(): DescribeState {
  if (!current) throw new Error('No shot loaded');
  const c = current;
  return {
    scene: c.ctx.scene,
    camera: c.rig.camera,
    lights: c.lights,
    hemis: c.hemis,
    focus: c.focus,
    fStop: c.fStop,
    exposure: c.ctx.shot.lighting.exposure * c.ctx.controls.get('post.exposure', 1) * c.exposureBias,
    ...(c.probe ? { ambientProbe: () => c.probe!.ambient() } : {}),
  };
}

/** Scene-contract sample of frame `frame` (camera, lights, exposure, fog) for another render backend. */
function sample(frame: number) {
  if (!current) throw new Error('No shot loaded');
  step(frame / current.fps);
  return sampleFrame(describeState(), frame);
}

/** Pose of every shared identity model at frame `frame` (cast → bone matrices), for drawing the same pose elsewhere. */
function poses(frame: number): Record<string, PoseSnapshot> {
  if (!current) throw new Error('No shot loaded');
  step(frame / current.fps);
  const out: Record<string, PoseSnapshot> = {};
  current.ctx.scene.traverse((o) => {
    const sk = o.userData?.skinned as SkinnedIdentity | undefined;
    if (sk && typeof o.userData.cast === 'string') out[o.userData.cast] = sk.snapshot();
  });
  return out;
}

/**
 * Foot-contact samples of every character at each of `frames` (FAE.feet v2, design §2.7): heel, ball and tip of the
 * drawn foot (the identity model when the character has one, else the procedural rig), the lowest boot vertices, the
 * leg joints, the ankle target and the plan's phase and active points (render/runtime/feet.ts). Frames may be
 * fractional (the measurement bisects between frames); the controller is a pure function of time, so any order works.
 */
function feet(frames: number[]): Record<string, FootContactSample[]> {
  if (!current) throw new Error('No shot loaded');
  const out: Record<string, FootContactSample[]> = {};
  const rigs: { root: THREE.Object3D; joints: Record<string, THREE.Object3D> }[] = [];
  current.ctx.scene.traverse((o) => {
    if (typeof o.userData?.cast !== 'string' || !o.name.startsWith('character:')) return;
    const joints: Record<string, THREE.Object3D> = {};
    for (const side of ['L', 'R'])
      for (const j of ['hip', 'knee', 'ankle', 'toe']) {
        const n = o.getObjectByName(`${j}${side}`);
        if (!n) throw new Error('character joint missing');
        joints[`${j}${side}`] = n;
      }
    rigs.push({ root: o, joints });
  });
  for (const f of frames) {
    step(f / current.fps);
    for (const s of footSamplesOf(rigs, f, f / current.fps, {}, current.rig.camera.layers)) (out[s.cast] ??= []).push(s);
  }
  return out;
}

/**
 * Tablet grip measurement of every character holding a tablet or clipboard at each of `frames`: contacts of the drawn
 * hand with the board, elbow flexion, screen orientation (character/runtime/grip-fit.ts; src/cli/grip.ts). `fit` is
 * the build-time fit result when the spec names a grip.
 */
function grip(frames: number[]): Record<string, { fit?: unknown; samples: GripSample[] }> {
  if (!current) throw new Error('No shot loaded');
  const out: Record<string, { fit?: unknown; samples: GripSample[] }> = {};
  for (const f of frames) {
    step(f / current.fps);
    current.ctx.scene.traverse((o) => {
      const probe = o.userData?.gripProbe as ((frame: number) => GripSample) | undefined;
      if (typeof o.userData?.cast !== 'string' || !probe) return;
      o.updateMatrixWorld(true);
      (out[o.userData.cast] ??= { fit: o.userData.gripFit, samples: [] }).samples.push(probe(f));
    });
  }
  return out;
}

/** GLB (base64) of the static set at frame `frame`, without characters, lights or cameras. */
async function exportSetAt(frame: number) {
  if (!current) throw new Error('No shot loaded');
  step(frame / current.fps);
  return exportSet(describeState());
}

declare global {
  interface Window {
    FAE: {
      load: typeof load;
      render: typeof render;
      inspect: typeof inspect;
      sample: typeof sample;
      exportSet: typeof exportSetAt;
      poses: typeof poses;
      feet: typeof feet;
      grip: typeof grip;
      errors: () => string[];
      ready: boolean;
    };
  }
}

window.FAE = { load, render, inspect, sample, exportSet: exportSetAt, poses, feet, grip, errors: () => [...errors], ready: true };
