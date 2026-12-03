/**
 * Browser entry point of the 3D runtime. Exposes window.FAE for the Node
 * host (src/3d/host/render-shot.ts):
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
import { addCharacter } from '../../animation/runtime/character.js';
import { createCameraRig, type CameraRigRuntime } from './camera.js';
import { createPost, type PostChain } from './post.js';
import { POST_CONTROLS } from '../library/catalog.js';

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
  ctx: BuildContext;
  lights: THREE.Light[];
  rig: CameraRigRuntime;
  post: PostChain;
  fps: number;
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
  await Promise.all([
    document.fonts.load('bold 40px "JetBrains Mono"'),
    document.fonts.load('40px "JetBrains Mono"'),
    document.fonts.load('600 40px "Inter"'),
  ]);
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
  if (current) {
    disposeScene(current.ctx.scene);
    current.ctx.materials.dispose();
    current = null;
  }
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
    ctx.controls.define(`${c.cast}.flashlight`, 1);
    addCharacter(ctx, c);
  }
  const duration = shot.duration;
  const rig = createCameraRig(ctx, shot.camera, width / height, duration);
  ctx.scene.add(rig.camera);
  const post = createPost(r, width, height, samples);
  post.setScene(ctx.scene, rig.camera);
  const lights: THREE.Light[] = [];
  ctx.scene.traverse((o) => (o as THREE.Light).isLight && !(o as THREE.HemisphereLight).isHemisphereLight && lights.push(o as THREE.Light));
  current = { ctx, rig, post, fps: payload.fps, lights };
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
  // Lights at zero intensity are removed from shading and shadow passes (big win on CPU rendering).
  for (const l of current.lights) l.visible = l.intensity > 1e-3;
  ctx.scene.updateMatrixWorld(true);
  rig.update(t);
}

function render(frame: number): string {
  if (!current || !renderer) throw new Error('No shot loaded');
  const t = frame / current.fps;
  step(t);
  const c = current.ctx.controls;
  renderer.toneMappingExposure = current.ctx.shot.lighting.exposure * c.get('post.exposure', 1);
  current.post.render(frame, { flash: c.get('post.flash'), glitch: c.get('post.glitch'), fade: c.get('post.fade') });
  return renderer.domElement.toDataURL('image/png');
}

declare global {
  interface Window {
    FAE: { load: typeof load; render: typeof render; errors: () => string[]; ready: boolean };
  }
}

window.FAE = { load, render, errors: () => [...errors], ready: true };
