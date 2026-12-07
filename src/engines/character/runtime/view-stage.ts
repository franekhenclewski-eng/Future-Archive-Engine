/**
 * The measurement stage shared by the browser-side comparison viewers (appearance-view.ts, grasp-view.ts): one sun of
 * irradiance E and a uniform world of radiance C, orthographic cameras, linear → sRGB output without tone mapping.
 * The Cycles side builds the same stage in Python (appearance_views.py, grasp_views.py). Units: a directional light
 * of intensity E and a Blender sun of strength E both give a white Lambert surface facing them a radiance E/π; a PMREM
 * of a plain background of radiance C lights it with C, as Cycles' world does.
 * Coordinates are Blender's (Z up), converted here: Blender (x, y, z) → three (x, z, −y).
 */
import * as THREE from 'three';

export interface ViewSpec {
  name: string;
  /** camera position and target, Blender coordinates (m) */
  eye: [number, number, number];
  target: [number, number, number];
  /** orthographic: width of the larger image side in metres (ignored with `lens`) */
  orthoScale: number;
  /**
   * perspective instead (the storyboard): focal length in mm on a 36 mm sensor fitted to the image's larger side, as the
   * Cycles side sets it (sensor_fit by the larger side, sensor 36 mm)
   */
  lens?: number;
  width: number;
  height: number;
  /**
   * `world`: the uniform world colour fills the background, as a Cycles render with an opaque film shows it (the
   * storyboard). Default: transparent, for the silhouette comparisons.
   */
  background?: 'transparent' | 'world';
}

export interface LightSpec {
  /** direction towards the sun, Blender coordinates */
  sun: [number, number, number];
  irradiance: number;
  /** uniform world radiance, linear RGB */
  world: [number, number, number];
}

export interface ViewResult {
  name: string;
  png: string;
}

export const toThree = (v: readonly [number, number, number] | number[]) => new THREE.Vector3(v[0]!, v[2]!, -v[1]!);

/** Light `scene` (around `model`'s bounds) and draw every view; returns PNG data URLs. */
export function renderViews(scene: THREE.Scene, model: THREE.Object3D, views: ViewSpec[], light: LightSpec): ViewResult[] {
  const w0 = views[0]!;
  const canvas = document.createElement('canvas');
  canvas.width = w0.width;
  canvas.height = w0.height;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setClearColor(0x000000, 0);

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color().setRGB(...light.world, THREE.LinearSRGBColorSpace);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(envScene, 0).texture;

  const box = new THREE.Box3().setFromObject(model);
  const centre = box.getCenter(new THREE.Vector3());
  const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1e-3);
  const sun = new THREE.DirectionalLight(0xffffff, light.irradiance);
  sun.position.copy(centre).addScaledVector(toThree(light.sun).normalize(), radius * 3);
  sun.target.position.copy(centre);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = Math.min(0.002, radius * 0.002);
  const sc = sun.shadow.camera as THREE.OrthographicCamera;
  sc.left = -radius;
  sc.right = radius;
  sc.top = radius;
  sc.bottom = -radius;
  sc.near = radius * 0.01;
  sc.far = radius * 6;
  scene.add(sun, sun.target);

  const out: ViewResult[] = [];
  for (const v of views) {
    renderer.setSize(v.width, v.height, false);
    const aspect = v.width / v.height;
    let cam: THREE.Camera;
    if (v.lens) {
      // the 36 mm sensor spans the larger side; three's fov is the vertical one
      const big = 2 * Math.atan(18 / v.lens);
      const vfov = aspect >= 1 ? 2 * Math.atan(Math.tan(big / 2) / aspect) : big;
      cam = new THREE.PerspectiveCamera((vfov * 180) / Math.PI, aspect, 0.05, 100);
    } else {
      const half = v.orthoScale / 2;
      const [hw, hh] = aspect >= 1 ? [half, half / aspect] : [half * aspect, half];
      cam = new THREE.OrthographicCamera(-hw, hw, hh, -hh, 0.01, 50);
    }
    cam.position.copy(toThree(v.eye));
    cam.up.set(0, 1, 0);
    (cam as THREE.PerspectiveCamera).updateProjectionMatrix?.();
    cam.lookAt(toThree(v.target));
    scene.background = v.background === 'world' ? new THREE.Color().setRGB(...light.world, THREE.LinearSRGBColorSpace) : null;
    renderer.render(scene, cam);
    out.push({ name: v.name, png: canvas.toDataURL('image/png') });
  }
  pmrem.dispose();
  renderer.dispose();
  return out;
}
