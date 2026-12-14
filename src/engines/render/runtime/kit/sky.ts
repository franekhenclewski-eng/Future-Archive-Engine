/**
 * Procedural sky dome for exterior locations and views through openings (observatory slit, windows).
 * Pure function of direction + uniforms: gradient, hashed stars, optional Milky Way band, overcast
 * cloud layer, a sun/afterglow lobe and an anomaly glow. Rendered behind everything (depth = far).
 */
import * as THREE from 'three';
import type { BuildContext } from '../context.js';
import { palette } from '../../../../core/style.js';

export interface SkyOptions {
  top: string;
  horizon: string;
  /** Star density 0..1 (0 = none). */
  stars?: number;
  milkyWay?: number;
  /** Overcast cloud cover 0..1. */
  clouds?: number;
  cloudColor?: string;
  /** Low sun / afterglow direction (azimuth radians, 0 = -Z) and colour. */
  glow?: { azimuth: number; color: string; strength: number; width?: number };
  radius?: number;
}

export interface SkyHandle {
  uniforms: Record<string, THREE.IUniform>;
  mesh: THREE.Mesh;
  /** Point on the sky sphere in a direction (azimuth from -Z toward +X, elevation), for sprites. */
  point(azimuth: number, elevation: number, dist?: number): THREE.Vector3;
}

export function skyDome(ctx: BuildContext, o: SkyOptions): SkyHandle {
  const glowDir = new THREE.Vector3(Math.sin(o.glow?.azimuth ?? 0), 0.05, -Math.cos(o.glow?.azimuth ?? 0)).normalize();
  const uniforms: Record<string, THREE.IUniform> = {
    uTop: { value: new THREE.Color(o.top) },
    uHorizon: { value: new THREE.Color(o.horizon) },
    uStars: { value: o.stars ?? 0 },
    uMilky: { value: o.milkyWay ?? 0 },
    uClouds: { value: o.clouds ?? 0 },
    uCloudColor: { value: new THREE.Color(o.cloudColor ?? '#1a1f26') },
    uGlowDir: { value: glowDir },
    uGlowColor: { value: new THREE.Color(o.glow?.color ?? '#000000') },
    uGlow: { value: o.glow?.strength ?? 0 },
    uGlowWidth: { value: o.glow?.width ?? 1 },
    uTime: { value: 0 },
    uAnomaly: { value: 0 },
    uAnomalyDir: { value: new THREE.Vector3(0, 0.6, -0.8).normalize() },
    uAnomalyColor: { value: new THREE.Color(palette.anomalyViolet) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: /* glsl */ `varying vec3 vDir; void main(){ vDir = normalize(position); vec4 p = projectionMatrix*modelViewMatrix*vec4(position,1.0); gl_Position = p.xyww; }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uTop, uHorizon, uCloudColor, uGlowDir, uGlowColor, uAnomalyDir, uAnomalyColor;
      uniform float uStars, uMilky, uClouds, uGlow, uGlowWidth, uTime, uAnomaly;
      varying vec3 vDir;
      float hash(vec3 p){ p = fract(p*0.3183099+0.1); p*=17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
      float noise(vec3 p){ vec3 i=floor(p); vec3 f=fract(p); f=f*f*(3.0-2.0*f);
        return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
                   mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z); }
      float fbm(vec3 p){ float a=0.5, s=0.0; for(int i=0;i<5;i++){ s+=a*noise(p); p*=2.03; a*=0.5; } return s; }
      void main(){
        vec3 d = normalize(vDir);
        float h = clamp(d.y, 0.0, 1.0);
        vec3 col = mix(uHorizon, uTop, pow(h, 0.45));
        // afterglow lobe around the sun direction, hugging the horizon
        float g = max(0.0, dot(normalize(vec3(d.x, 0.0, d.z)), normalize(vec3(uGlowDir.x, 0.0, uGlowDir.z))));
        col += uGlowColor * uGlow * pow(g, 3.0 / uGlowWidth) * exp(-h * 7.0);
        // stars + milky way
        float mw = exp(-pow(dot(d, normalize(vec3(0.3, 0.45, 0.84))) * 3.2, 2.0)) * uMilky;
        vec3 cell = floor(d * 520.0);
        float s = hash(cell);
        float th = 1.0 - 0.006 * uStars - 0.01 * mw;
        float star = step(th, s) * smoothstep(0.01, 0.2, h) * (0.35 + 0.65 * hash(cell + 3.1));
        col += vec3(0.9, 0.93, 1.0) * star * (1.0 - uClouds * 0.9);
        col += vec3(0.55, 0.6, 0.75) * mw * 0.05 * fbm(d * 18.0) * smoothstep(0.0, 0.2, h) * (1.0 - uClouds);
        // overcast: drifting fbm layer
        if (uClouds > 0.0) {
          vec3 q = d / max(0.08, d.y) * 0.6 + vec3(uTime * 0.01, 0.0, uTime * 0.004);
          float c = smoothstep(0.35, 0.8, fbm(q * 1.5)) * uClouds;
          col = mix(col, uCloudColor * (0.7 + 0.6 * fbm(q * 4.0)), c * smoothstep(0.0, 0.15, h));
        }
        // anomaly: soft point source with a faint halo
        float a = max(0.0, dot(d, uAnomalyDir));
        col += uAnomalyColor * uAnomaly * (pow(a, 4000.0) * 6.0 + pow(a, 120.0) * 0.35);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const r = o.radius ?? 450;
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, 48, 24), mat);
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  mesh.userData.exportNote = 'sky dome (procedural shader; other backends use the world colour from the scene contract)';
  ctx.scene.add(mesh);
  ctx.onUpdate((t) => (uniforms.uTime.value = t));
  return {
    uniforms,
    mesh,
    point(az, el, dist = r * 0.9) {
      return new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).multiplyScalar(dist);
    },
  };
}

/** Distant ridge silhouettes on a ring (cheap parallax for exteriors). */
export function ridgeRing(ctx: BuildContext, radius: number, height: number, color: string, seed: number, segments = 160) {
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const n = Math.sin(a * 3 + seed) * 0.35 + Math.sin(a * 7.3 + seed * 2) * 0.2 + Math.sin(a * 17.1 + seed * 3) * 0.08 + 0.5;
    const hgt = height * Math.max(0.05, n);
    pos.push(Math.sin(a) * radius, -2, -Math.cos(a) * radius, Math.sin(a) * radius, hgt, -Math.cos(a) * radius);
    if (i < segments) {
      const k = i * 2;
      idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, fog: true }));
  ctx.scene.add(m);
  return m;
}
