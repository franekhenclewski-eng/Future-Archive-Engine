/**
 * Screen-space single-scattering pass (docs/ATMOSPHERE.md "In-scattering in Three.js"): the light that the shot's
 * medium scatters towards the camera, which Three.js' FogExp2 does not have and Cycles' volume does.
 *
 * Per pixel, the camera ray is marched from the lens to the first opaque surface (the scene depth, capped at
 * MAX_DISTANCE). At each step every selected point, spot and directional light contributes
 *   σ · albedo · phase_HG(g, θ) · intensity · attenuation · spot cone · shadow · exp(−σ t) · dt
 * — the same single-scattering integral Cycles evaluates for its Principled Volume, with the same parameters:
 *   σ       = fogDensity² · FOG_MATCH_DISTANCE · densityScale (render_contract.py apply_fog: the volume matched to the
 *             FogExp2 transmittance at 6 m),
 *   albedo  = min(1, 0.6 + fog colour) per channel (the volume colour Cycles uses),
 *   g       = the profile's anisotropy; θ the angle between the light's direction of travel and the direction to the
 *             camera,
 *   attenuation as Three.js lights a surface (decay, range), spot cone as Three.js (angle, penumbra),
 *   shadow  from the light's own shadow map when it casts one (spot and directional lights); point lights and lights
 *           without shadows are unshadowed (documented difference: their beams pass through occluders).
 * The Cycles fog domain casts no shadows (`visible_shadow` off), so the light reaching the medium is not attenuated by
 * it; this pass does the same. The march runs at half resolution with a fixed per-pixel jitter and is added to the
 * HDR image before AO, bloom and tone mapping, so it blooms and grades like everything else. The FogExp2 blend is kept:
 * its fog colour still stands in for the scattered ambient (world) light, which this pass does not include.
 *
 * Used only when a shot opts in (atmosphere profile `inscatter`, or the lookref experiment); otherwise this file is
 * never reached and the frame is unchanged.
 */
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { FOG_MATCH_DISTANCE } from '../../../core/look/atmosphere.js';
import type { ResolvedLook } from '../../../core/look/index.js';

/** Rays end at this distance when nothing opaque is nearer (the sky, far geometry), metres. */
export const MAX_DISTANCE = 30;
/** Lights taken into account, strongest first. */
export const MAX_LIGHTS = 8;
/** March steps per ray. */
export const STEPS = 32;

export interface InScatterOptions {
  /** Henyey–Greenstein anisotropy of the profile */
  anisotropy: number;
  /** the profile's Cycles density factor */
  densityScale: number;
  /** multiplier on the result (1 = the physical single-scattering estimate) */
  strength: number;
}

/**
 * The pass options of a shot: the experiment's strength, else the atmosphere profile's `inscatter`; none without a
 * look atmosphere or at strength 0 (then the post chain is exactly the legacy one).
 */
export function inscatterOptions(look: ResolvedLook | undefined, experiment?: number): { inscatter?: InScatterOptions } {
  const atm = look?.atmosphere;
  const strength = experiment ?? look?.inscatter ?? atm?.inscatter ?? 0; // experiment > shot (D4) > profile
  if (!atm || !(strength > 0)) return {};
  return { inscatter: { anisotropy: atm.volume.anisotropy, densityScale: atm.volume.densityScale, strength } };
}

type Punctual = THREE.PointLight | THREE.SpotLight | THREE.DirectionalLight;

/** Lights the pass uses: point/spot/directional, visible, strongest first (intensity at 1 m), at most MAX_LIGHTS. */
export function pickLights(lights: THREE.Light[]): Punctual[] {
  return lights
    .filter((l): l is Punctual => ((l as THREE.PointLight).isPointLight || (l as THREE.SpotLight).isSpotLight || (l as THREE.DirectionalLight).isDirectionalLight) && l.intensity > 1e-3)
    .sort((a, b) => b.intensity - a.intensity)
    .slice(0, MAX_LIGHTS);
}

function fragmentShader(lights: Punctual[]): string {
  const decl: string[] = [];
  const body: string[] = [];
  lights.forEach((l, i) => {
    const spot = (l as THREE.SpotLight).isSpotLight;
    const dir = (l as THREE.DirectionalLight).isDirectionalLight;
    const shadow = l.castShadow && (spot || dir);
    decl.push(`uniform vec3 uColor${i}; uniform vec3 uPos${i}; uniform vec3 uDir${i}; uniform vec4 uCone${i};`);
    if (shadow) decl.push(`uniform sampler2DShadow uShadow${i}; uniform mat4 uShadowMatrix${i}; uniform float uShadowBias${i};`);
    body.push(`{
      ${
        dir
          ? `vec3 toL = -uDir${i}; float att = 1.0;`
          : `vec3 Lv = uPos${i} - p; float d = length(Lv); vec3 toL = Lv / max(d, 1e-4); float att = 1.0 / max(pow(d, uCone${i}.z), 0.01);
      if (uCone${i}.w > 0.0) { float w = clamp(1.0 - pow(d / uCone${i}.w, 4.0), 0.0, 1.0); att *= w * w; }`
      }
      ${spot ? `att *= smoothstep(uCone${i}.x, uCone${i}.y, dot(-toL, uDir${i}));` : ''}
      ${
        shadow
          ? `vec4 sc = uShadowMatrix${i} * vec4(p, 1.0); sc.xyz /= sc.w; sc.z += uShadowBias${i};
      if (sc.x >= 0.0 && sc.x <= 1.0 && sc.y >= 0.0 && sc.y <= 1.0 && sc.z <= 1.0) att *= texture(uShadow${i}, sc.xyz);`
          : ''
      }
      float c = dot(-toL, toCam);
      float ph = (1.0 - g2) / (12.566371 * pow(max(1.0 + g2 - 2.0 * uG * c, 1e-4), 1.5));
      acc += uColor${i} * (att * ph) * tr;
    }`);
  });
  return /* glsl */ `
    #include <packing>
    uniform sampler2D tDepth;
    uniform mat4 uProjInv; uniform mat4 uCamWorld; uniform float uNear, uFar;
    uniform float uSigma, uG; uniform vec3 uAlbedo;
    ${decl.join('\n')}
    varying vec2 vUv;
    float hash(vec2 p) { p = fract(p * vec2(443.897, 441.423)); p += dot(p, p.yx + 19.19); return fract((p.x + p.y) * p.x); }
    void main() {
      float depth = texture2D(tDepth, vUv).x;
      vec4 ndc = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
      vec4 vp = uProjInv * ndc; vp /= vp.w;
      float dist = depth >= 1.0 ? ${MAX_DISTANCE.toFixed(1)} : min(length(vp.xyz), ${MAX_DISTANCE.toFixed(1)});
      vec3 camPos = (uCamWorld * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
      vec3 rayW = normalize((uCamWorld * vec4(normalize(vp.xyz), 0.0)).xyz);
      vec3 toCam = -rayW;
      float g2 = uG * uG;
      float dt = dist / ${STEPS.toFixed(1)};
      float j = hash(gl_FragCoord.xy);
      vec3 sum = vec3(0.0);
      for (int s = 0; s < ${STEPS}; s++) {
        float t = (float(s) + j) * dt;
        vec3 p = camPos + rayW * t;
        float tr = exp(-uSigma * t);
        vec3 acc = vec3(0.0);
        ${body.join('\n')}
        sum += acc;
      }
      gl_FragColor = vec4(sum * uSigma * uAlbedo * dt, 1.0);
    }`;
}

const VERTEX = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const COMPOSITE = /* glsl */ `
  uniform sampler2D tDiffuse; uniform sampler2D tScatter; uniform float uStrength;
  varying vec2 vUv;
  void main() { vec4 c = texture2D(tDiffuse, vUv); gl_FragColor = vec4(c.rgb + texture2D(tScatter, vUv).rgb * uStrength, c.a); }`;

/**
 * The pass. Needs the depth of the scene render: `captureDepth()` returns a pass to put directly after the RenderPass
 * (it records which target the scene was drawn into); this pass itself can then sit anywhere before bloom.
 */
export class InScatterPass extends Pass {
  private readonly lights: Punctual[];
  private readonly march: THREE.ShaderMaterial;
  private readonly composite: THREE.ShaderMaterial;
  private readonly marchQuad: FullScreenQuad;
  private readonly compositeQuad: FullScreenQuad;
  private readonly target: THREE.WebGLRenderTarget;
  private depth: THREE.DepthTexture | null = null;

  constructor(
    private scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
    lights: THREE.Light[],
    width: number,
    height: number,
    private opts: InScatterOptions,
  ) {
    super();
    this.lights = pickLights(lights);
    const uniforms: Record<string, THREE.IUniform> = {
      tDepth: { value: null },
      uProjInv: { value: new THREE.Matrix4() },
      uCamWorld: { value: new THREE.Matrix4() },
      uNear: { value: 0.1 },
      uFar: { value: 100 },
      uSigma: { value: 0 },
      uG: { value: opts.anisotropy },
      uAlbedo: { value: new THREE.Vector3(1, 1, 1) },
    };
    this.lights.forEach((_l, i) => {
      uniforms[`uColor${i}`] = { value: new THREE.Vector3() };
      uniforms[`uPos${i}`] = { value: new THREE.Vector3() };
      uniforms[`uDir${i}`] = { value: new THREE.Vector3() };
      uniforms[`uCone${i}`] = { value: new THREE.Vector4() };
      uniforms[`uShadow${i}`] = { value: null };
      uniforms[`uShadowMatrix${i}`] = { value: new THREE.Matrix4() };
      uniforms[`uShadowBias${i}`] = { value: 0 };
    });
    this.march = new THREE.ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: fragmentShader(this.lights), depthTest: false, depthWrite: false });
    this.composite = new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: null }, tScatter: { value: null }, uStrength: { value: opts.strength } },
      vertexShader: VERTEX,
      fragmentShader: COMPOSITE,
      depthTest: false,
      depthWrite: false,
    });
    this.marchQuad = new FullScreenQuad(this.march);
    this.compositeQuad = new FullScreenQuad(this.composite);
    this.target = new THREE.WebGLRenderTarget(Math.max(1, Math.round(width / 2)), Math.max(1, Math.round(height / 2)), { type: THREE.HalfFloatType });
  }

  /** A pass for directly after the RenderPass: remembers the depth texture of the target the scene was drawn into. */
  captureDepth(): Pass {
    const self = this;
    const p = new (class extends Pass {
      override render(_r: THREE.WebGLRenderer, _w: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget) {
        self.depth = read.depthTexture;
      }
    })();
    p.needsSwap = false;
    return p;
  }

  /** Lights the pass uses (for the report). */
  get lightCount(): number {
    return this.lights.length;
  }

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget) {
    const u = this.march.uniforms;
    const fog = this.scene.fog as THREE.FogExp2 | null;
    const density = fog && (fog as THREE.FogExp2).isFogExp2 ? fog.density : 0;
    const sigma = density * density * FOG_MATCH_DISTANCE * this.opts.densityScale;
    if (sigma <= 0 || !this.depth || !this.lights.length) {
      // nothing to scatter: pass the image through
      this.composite.uniforms.tDiffuse.value = readBuffer.texture;
      this.composite.uniforms.tScatter.value = null;
      this.composite.uniforms.uStrength.value = 0;
      renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
      this.compositeQuad.render(renderer);
      return;
    }
    const cam = this.camera;
    cam.updateMatrixWorld();
    u.tDepth.value = this.depth;
    u.uProjInv.value.copy(cam.projectionMatrixInverse);
    u.uCamWorld.value.copy(cam.matrixWorld);
    u.uNear.value = cam.near;
    u.uFar.value = cam.far;
    u.uSigma.value = sigma;
    const fc = fog!.color;
    u.uAlbedo.value.set(Math.min(1, 0.6 + fc.r), Math.min(1, 0.6 + fc.g), Math.min(1, 0.6 + fc.b));
    const pos = new THREE.Vector3();
    const tgt = new THREE.Vector3();
    this.lights.forEach((l, i) => {
      const on = l.visible ? l.intensity : 0;
      u[`uColor${i}`].value.set(l.color.r * on, l.color.g * on, l.color.b * on);
      l.getWorldPosition(pos);
      u[`uPos${i}`].value.copy(pos);
      const spot = l as THREE.SpotLight;
      if (spot.isSpotLight || (l as THREE.DirectionalLight).isDirectionalLight) {
        spot.target.getWorldPosition(tgt);
        u[`uDir${i}`].value.copy(tgt.sub(pos).normalize());
      }
      const p = l as THREE.PointLight;
      const cone = u[`uCone${i}`].value as THREE.Vector4;
      if (spot.isSpotLight) cone.set(Math.cos(spot.angle), Math.cos(spot.angle * (1 - spot.penumbra)), spot.decay, spot.distance);
      else cone.set(-2, -1, p.decay ?? 2, p.distance ?? 0);
      if (l.castShadow && l.shadow?.map?.depthTexture) {
        u[`uShadow${i}`].value = l.shadow.map.depthTexture;
        u[`uShadowMatrix${i}`].value.copy(l.shadow.matrix);
        u[`uShadowBias${i}`].value = l.shadow.bias;
      }
    });
    renderer.setRenderTarget(this.target);
    this.marchQuad.render(renderer);
    this.composite.uniforms.tDiffuse.value = readBuffer.texture;
    this.composite.uniforms.tScatter.value = this.target.texture;
    this.composite.uniforms.uStrength.value = this.opts.strength;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.compositeQuad.render(renderer);
  }

  override dispose() {
    this.target.dispose();
    this.march.dispose();
    this.composite.dispose();
    this.marchQuad.dispose();
    this.compositeQuad.dispose();
  }
}
