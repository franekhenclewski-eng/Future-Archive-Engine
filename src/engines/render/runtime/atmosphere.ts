/**
 * Atmospheric effects. All particle motion happens in the vertex shader as a
 * pure function of time, so any frame can be rendered in isolation.
 */
import * as THREE from 'three';
import { prng } from '../../../core/math.js';
import { radialTexture } from './textures.js';

const particleSprite = () =>
  radialTexture(64, [
    [0, 'rgba(255,255,255,1)'],
    [0.35, 'rgba(255,255,255,0.45)'],
    [1, 'rgba(255,255,255,0)'],
  ]);

export interface ParticleField {
  points: THREE.Points;
  update(t: number, density: number, wind: number): void;
}

/**
 * Particles in an axis-aligned box that wrap around (mod) as they drift.
 * mode "dust": slow brownian float, tiny, warm-lit. mode "snow": falling + wind.
 */
export function particleField(opts: { count: number; box: THREE.Box3; mode: 'dust' | 'snow' | 'rain'; color: string; size: number; seed: number; opacity: number }): ParticleField {
  const rand = prng(opts.seed);
  const n = opts.count;
  const pos = new Float32Array(n * 3);
  const rnd = new Float32Array(n * 4);
  const size = new THREE.Vector3();
  opts.box.getSize(size);
  for (let i = 0; i < n; i++) {
    pos[i * 3] = rand();
    pos[i * 3 + 1] = rand();
    pos[i * 3 + 2] = rand();
    rnd[i * 4] = rand();
    rnd[i * 4 + 1] = rand();
    rnd[i * 4 + 2] = rand();
    rnd[i * 4 + 3] = rand();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('rnd', new THREE.BufferAttribute(rnd, 4));
  const uniforms = {
    uTime: { value: 0 },
    uMin: { value: opts.box.min.clone() },
    uSize: { value: size },
    uDensity: { value: 1 },
    uWind: { value: 0 },
    uPointSize: { value: opts.size },
    uColor: { value: new THREE.Color(opts.color) },
    uOpacity: { value: opts.opacity },
    uMap: { value: particleSprite() },
    uSnow: { value: opts.mode === 'snow' ? 1 : 0 },
    uRain: { value: opts.mode === 'rain' ? 1 : 0 },
    uPixel: { value: 1 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
    vertexShader: /* glsl */ `
      attribute vec4 rnd;
      uniform float uTime, uDensity, uWind, uPointSize, uSnow, uRain, uPixel;
      uniform vec3 uMin, uSize;
      varying float vAlpha;
      void main() {
        vec3 p = position;
        float t = uTime;
        if (uRain > 0.5) {
          // rain: fast fall (box units/s; boxes are ~8-12 m tall), slanted by wind
          float fall = 0.9 + rnd.x * 0.5;
          p.y -= t * fall;
          p.x += t * (0.05 + uWind * 0.35) * (0.8 + rnd.y * 0.4);
        } else if (uSnow > 0.5) {
          float fall = 0.08 + rnd.x * 0.06;
          p.y -= t * fall;
          p.x += t * (0.03 + uWind * 0.25) * (0.6 + rnd.y) + sin(t * (0.6 + rnd.z) + rnd.w * 6.28) * 0.01;
          p.z += sin(t * 0.4 + rnd.x * 6.28) * 0.01;
        } else {
          p.x += sin(t * (0.07 + rnd.x * 0.08) + rnd.y * 6.28) * 0.012;
          p.y += t * (rnd.z - 0.45) * 0.006 + sin(t * 0.11 + rnd.w * 6.28) * 0.01;
          p.z += cos(t * (0.06 + rnd.w * 0.07) + rnd.x * 6.28) * 0.012;
        }
        p = fract(p);
        vec3 world = uMin + p * uSize;
        vec4 mv = modelViewMatrix * vec4(world, 1.0);
        gl_Position = projectionMatrix * mv;
        float visible = step(rnd.w, uDensity);
        vAlpha = visible * (0.35 + 0.65 * rnd.y);
        gl_PointSize = uPointSize * uPixel * (0.5 + rnd.z) / max(0.2, -mv.z);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform vec3 uColor;
      uniform float uOpacity, uRain;
      varying float vAlpha;
      void main() {
        vec4 s = texture2D(uMap, gl_PointCoord);
        if (uRain > 0.5) {
          // a thin vertical streak inside the point sprite
          vec2 q = gl_PointCoord - 0.5;
          float streak = (1.0 - smoothstep(0.015, 0.05, abs(q.x + q.y * 0.12))) * (1.0 - smoothstep(0.3, 0.5, abs(q.y)));
          s = vec4(1.0, 1.0, 1.0, streak);
        }
        gl_FragColor = vec4(uColor * s.rgb, s.a * vAlpha * uOpacity);
      }`,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 10;
  return {
    points,
    update(t, density, wind) {
      uniforms.uTime.value = t;
      uniforms.uDensity.value = density;
      uniforms.uWind.value = wind;
    },
  };
}

/**
 * Fake volumetric light cone (flashlights, lamp shafts). Additive, soft edges,
 * fades along its length. Apex at origin, pointing down -Y; parent and orient it.
 */
export function lightCone(length: number, radius: number, color: string, opacity: number): THREE.Mesh {
  const geo = new THREE.ConeGeometry(radius, length, 48, 1, true);
  geo.translate(0, -length / 2, 0);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(color) }, uOpacity: { value: opacity }, uLength: { value: length } },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      varying float vAlong; varying vec3 vN; varying vec3 vView; varying float vAxisFade;
      uniform float uLength;
      void main(){
        vAlong = clamp(-position.y / uLength, 0.0, 1.0);
        vec4 mv = modelViewMatrix * vec4(position,1.0);
        vN = normalize(normalMatrix * normal);
        vView = normalize(-mv.xyz);
        // looking down the beam axis would stack the additive shell into a wall of haze: fade it out
        vec3 axis = normalize((modelViewMatrix * vec4(0.0, -1.0, 0.0, 0.0)).xyz);
        vec3 apex = (modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        float along = abs(dot(axis, normalize(-apex)));
        vAxisFade = 1.0 - smoothstep(0.55, 0.92, along);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying float vAlong; varying vec3 vN; varying vec3 vView; varying float vAxisFade;
      uniform vec3 uColor; uniform float uOpacity;
      void main(){
        float edge = pow(abs(dot(vN, vView)), 1.6);
        float fall = pow(1.0 - vAlong, 1.4) * smoothstep(0.0, 0.08, vAlong);
        gl_FragColor = vec4(uColor, edge * fall * uOpacity * vAxisFade);
      }`,
  });
  const m = new THREE.Mesh(geo, mat);
  m.renderOrder = 5;
  m.userData.exportNote = 'haze light cone (fake volumetric; other backends use their fog volume)';
  return m;
}

export function setConeOpacity(cone: THREE.Mesh, opacity: number) {
  (cone.material as THREE.ShaderMaterial).uniforms.uOpacity.value = opacity;
  cone.visible = opacity > 0.001;
}

/** Soft additive billboard glow (halo around bright sources, helps bloom read). */
export function glowSprite(color: string, scale: number, opacity = 1): THREE.Sprite {
  const mat = new THREE.SpriteMaterial({
    map: radialTexture(128, [
      [0, 'rgba(255,255,255,1)'],
      [0.2, 'rgba(255,255,255,0.5)'],
      [0.55, 'rgba(255,255,255,0.12)'],
      [1, 'rgba(255,255,255,0)'],
    ]),
    color: new THREE.Color(color),
    transparent: true,
    opacity,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const s = new THREE.Sprite(mat);
  s.scale.setScalar(scale);
  return s;
}
