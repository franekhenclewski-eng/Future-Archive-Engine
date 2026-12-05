/**
 * Parity matte (src/cli/parity.ts): an object-ID mask of the characters, independent of light, material and
 * background. The frame is drawn with every character surface flat white and every opaque set surface flat black
 * (so the set still hides what it covers), on a black background, without fog, lights, tone mapping or post.
 * A dark visor on a dark wall is as white as a lit suit, which a frame-minus-plate difference is not.
 *
 * The same classification is applied by the Cycles backend (cycles/blender/parity.py), so both mattes describe the
 * same thing:
 *   character  every mesh and line below a character root → white (transparent visors included: the helmet's shape
 *              is part of the silhouette)
 *   set        opaque meshes → black occluders; see-through surfaces (opacity < 0.98, transmission > 0.5, custom
 *              shaders such as the haze cones, which are not exported to Cycles) → not drawn; points, lines and
 *              sprites (dust, wires, labels) → not drawn
 *
 * Materials are swapped only for the one draw and restored afterwards, so the scene's updaters never see them.
 */
import * as THREE from 'three';

const WHITE = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 1, 1), toneMapped: false });
const WHITE_LINE = new THREE.LineBasicMaterial({ color: new THREE.Color(1, 1, 1), toneMapped: false });
const BLACK = new THREE.MeshBasicMaterial({ color: new THREE.Color(0, 0, 0), toneMapped: false });
const NONE = new THREE.MeshBasicMaterial({ visible: false });

type Mat = THREE.Material & { opacity: number; transmission?: number; side?: THREE.Side };

/** A set surface the camera sees through (left out of the matte; the Cycles side applies the same rule). */
export function seeThrough(m: Mat): boolean {
  if ((m as THREE.ShaderMaterial).isShaderMaterial) return true;
  if ((m.transmission ?? 0) > 0.5) return true;
  return m.transparent && m.opacity < 0.98;
}

function sided(base: THREE.MeshBasicMaterial, side: THREE.Side | undefined, cache: Map<string, THREE.MeshBasicMaterial>) {
  const s = side ?? THREE.FrontSide;
  if (s === THREE.FrontSide) return base;
  const key = `${base.uuid}:${s}`;
  let m = cache.get(key);
  if (!m) {
    m = base.clone();
    m.side = s;
    cache.set(key, m);
  }
  return m;
}

/**
 * A reflective set surface (the "reflective objects" region of the look reference suite): metallic, glossy or glass.
 * Character surfaces are not counted (they have their own region).
 */
export function reflective(m: Mat): boolean {
  const s = m as Mat & { metalness?: number; roughness?: number };
  if (s.metalness === undefined || s.roughness === undefined) return (m.transmission ?? 0) > 0.5;
  return s.metalness >= 0.6 || s.roughness <= 0.2 || (m.transmission ?? 0) > 0.5;
}

/**
 * Draw the matte of `characters` (root objects) with `camera` into the canvas, then restore the scene.
 * With `mode` 'reflective' the white set is the reflective set surfaces instead (characters become black occluders;
 * glass is drawn white rather than left out).
 */
export function renderMatte(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  characters: Set<THREE.Object3D>,
  mode: 'characters' | 'reflective' = 'characters',
): { character: number; occluders: number; hidden: number } {
  const restore: (() => void)[] = [];
  const cache = new Map<string, THREE.MeshBasicMaterial>();
  const count = { character: 0, occluders: 0, hidden: 0 };
  const inCharacter = (o: THREE.Object3D) => {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) if (characters.has(p)) return true;
    return false;
  };
  scene.traverse((o) => {
    if (!o.visible) return;
    const mesh = o as THREE.Mesh;
    const line = o as THREE.Line;
    const hide = () => {
      o.visible = false;
      restore.push(() => (o.visible = true));
      count.hidden++;
    };
    if ((o as THREE.Points).isPoints || (o as THREE.Sprite).isSprite) return hide();
    const own = mode === 'characters' && inCharacter(o);
    if (line.isLine) {
      if (!own) return hide();
      const prev = line.material;
      line.material = WHITE_LINE;
      restore.push(() => (line.material = prev));
      count.character++;
      return;
    }
    if (!mesh.isMesh) return;
    const prev = mesh.material;
    const mats = (Array.isArray(prev) ? prev : [prev]) as Mat[];
    if (mode === 'reflective' && !inCharacter(o)) {
      if (mats.every((m) => !reflective(m) && seeThrough(m))) return hide();
      mesh.material = Array.isArray(prev)
        ? mats.map((m) => (reflective(m) ? sided(WHITE, m.side, cache) : seeThrough(m) ? NONE : sided(BLACK, m.side, cache)))
        : sided(reflective(mats[0]) ? WHITE : BLACK, mats[0].side, cache);
      count[mats.some(reflective) ? 'character' : 'occluders']++;
    } else if (own) {
      mesh.material = Array.isArray(prev) ? mats.map((m) => sided(WHITE, m.side, cache)) : sided(WHITE, mats[0].side, cache);
      count.character++;
    } else {
      if (mats.every(seeThrough)) return hide();
      // a mesh with several materials leaves its see-through groups out
      mesh.material = Array.isArray(prev) ? mats.map((m) => (seeThrough(m) ? NONE : sided(BLACK, m.side, cache))) : sided(BLACK, mats[0].side, cache);
      count.occluders++;
    }
    restore.push(() => (mesh.material = prev));
  });
  const bg = scene.background;
  const fog = scene.fog;
  const env = scene.environment;
  const tone = renderer.toneMapping;
  scene.background = new THREE.Color(0, 0, 0);
  scene.fog = null;
  scene.environment = null;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setRenderTarget(null);
  renderer.render(scene, camera);
  renderer.toneMapping = tone;
  scene.background = bg;
  scene.fog = fog;
  scene.environment = env;
  for (const r of restore.reverse()) r();
  return count;
}
