/**
 * Post-processing chain — the "Future Archive look".
 * Render (MSAA, HDR half-float) → Bloom → ACES tonemap + sRGB → Archive grade
 * (split-tone, saturation, contrast, vignette, chromatic aberration, grain,
 * flash, interference glitch, fade). Grain is seeded per frame: deterministic.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { BokehPass } from 'three/addons/postprocessing/BokehPass.js';
import { grade } from '../../../core/style.js';
import { InScatterPass, type InScatterOptions } from './inscatter.js';

/** High pass of the 'excess' bloom model: the radiance above the luminance threshold, hue kept (Cycles Glare). */
const EXCESS_HIGH_PASS = /* glsl */ `
uniform sampler2D tDiffuse;
uniform float luminosityThreshold;
uniform float smoothWidth;
uniform vec3 defaultColor;
uniform float defaultOpacity;
varying vec2 vUv;
void main() {
  vec4 texel = texture2D( tDiffuse, vUv );
  float v = dot( texel.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
  float e = max( v - luminosityThreshold, 0.0 );
  gl_FragColor = vec4( texel.rgb * ( e / max( v, 1e-4 ) ), 1.0 );
}`;
import { UNREAL_BLOOM_GAIN, type BloomSpec, type GradeParams } from '../../../core/look/grade.js';
import { BLOOM_CLAMP_GLSL } from '../../../core/look/bloom-clamp.js';

/**
 * The two high passes with the bloom input clamp (look.bloomClamp, src/core/look/bloom-clamp.ts): the texel is
 * limited to the ceiling luminance before the threshold. Used only when a clamp is set, so without one the shaders
 * (and the output) are exactly the ones above / three's own.
 */
const UNREAL_HIGH_PASS_CLAMPED = /* glsl */ `
uniform sampler2D tDiffuse;
uniform vec3 defaultColor;
uniform float defaultOpacity;
uniform float luminosityThreshold;
uniform float smoothWidth;
varying vec2 vUv;
${BLOOM_CLAMP_GLSL}
void main() {
  vec4 texel = faeClamp( texture2D( tDiffuse, vUv ) );
  float v = dot( texel.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
  vec4 outputColor = vec4( defaultColor.rgb, defaultOpacity );
  float alpha = smoothstep( luminosityThreshold, luminosityThreshold + smoothWidth, v );
  gl_FragColor = mix( outputColor, texel, alpha );
}`;
const EXCESS_HIGH_PASS_CLAMPED = EXCESS_HIGH_PASS.replace('varying vec2 vUv;', `varying vec2 vUv;\n${BLOOM_CLAMP_GLSL}`).replace(
  'vec4 texel = texture2D( tDiffuse, vUv );',
  'vec4 texel = faeClamp( texture2D( tDiffuse, vUv ) );',
);
export { dofAperture } from './optics.js';

const ArchiveGradeShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uFrame: { value: 0 },
    uResolution: { value: new THREE.Vector2(1080, 1920) },
    uGrain: { value: grade.grain },
    uVignette: { value: grade.vignette },
    uCA: { value: grade.chromaticAberration },
    uSaturation: { value: grade.saturation },
    uContrast: { value: grade.contrast },
    uShadowTint: { value: new THREE.Vector3(...grade.shadowTint) },
    uHighlightTint: { value: new THREE.Vector3(...grade.highlightTint) },
    uFlash: { value: 0 },
    uGlitch: { value: 0 },
    uFade: { value: 0 },
    uDistortion: { value: 0 },
  },
  vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform float uFrame, uGrain, uVignette, uCA, uSaturation, uContrast, uFlash, uGlitch, uFade, uDistortion;
    uniform vec2 uResolution; uniform vec3 uShadowTint, uHighlightTint;
    varying vec2 vUv;
    float hash(vec2 p){ p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
    void main(){
      vec2 uv = vUv;
      // interference: horizontal tearing in bands
      if (uGlitch > 0.001) {
        float band = floor(uv.y * 48.0);
        float r = hash(vec2(band, floor(uFrame*0.5)));
        float tear = step(1.0 - uGlitch*0.35, r) * (hash(vec2(band, uFrame)) - 0.5) * 0.08 * uGlitch;
        uv.x += tear;
      }
      // lens barrel distortion (camera profiles of the look library; 0 = off, the legacy path)
      if (uDistortion != 0.0) { vec2 dd = uv - 0.5; uv = 0.5 + dd * (1.0 + uDistortion * dot(dd, dd) * 2.0); }
      vec2 dir = uv - 0.5;
      float ca = uCA + uGlitch*0.008;
      vec3 col;
      col.r = texture2D(tDiffuse, uv + dir*ca).r;
      col.g = texture2D(tDiffuse, uv).g;
      col.b = texture2D(tDiffuse, uv - dir*ca).b;
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      // split tone: cold shadows, warm highlights
      vec3 tint = mix(uShadowTint, uHighlightTint, smoothstep(0.15, 0.75, luma));
      col *= tint;
      col = mix(vec3(luma), col, uSaturation);
      col = (col - 0.5) * uContrast + 0.5;
      // vignette (portrait-aware: stronger vertically)
      vec2 v = dir * vec2(1.0, 0.82);
      float vig = smoothstep(0.85, 0.25, length(v) * (1.0 + uVignette));
      col *= mix(1.0, vig, uVignette * 1.6);
      // flash: exposure blowout toward warm white
      col = mix(col, vec3(1.0, 0.98, 1.0), clamp(uFlash, 0.0, 1.0));
      col += uFlash * 0.4;
      // film grain, luminance-weighted (more in mids)
      float g = hash(uv * uResolution + vec2(uFrame*17.0, uFrame*31.0)) - 0.5;
      col += g * uGrain * (0.6 + 0.8*(1.0 - abs(luma - 0.45)*2.0));
      col *= 1.0 - clamp(uFade, 0.0, 1.0);
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }`,
};

export interface PostChain {
  composer: EffectComposer;
  gradePass: ShaderPass;
  bloom: UnrealBloomPass;
  ao: GTAOPass | null;
  dof: BokehPass | null;
  setScene(scene: THREE.Scene, camera: THREE.Camera): void;
  /** Focus distance (m), aperture factor (see dofAperture) — call per frame when DOF is active. */
  setFocus(distance: number, aperture: number): void;
  render(frame: number, controls: { flash: number; glitch: number; fade: number }): void;
  dispose(): void;
}

export function createPost(
  renderer: THREE.WebGLRenderer,
  width: number,
  height: number,
  samples: number,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  opts: {
    ao: boolean;
    dof: boolean;
    raw?: boolean;
    /** grade without the archive grade pass (bloom on): input of the shared post stage equivalence check */
    ungraded?: boolean;
    /** a look's grade and lens (src/core/look/grade.ts); absent = the ARCHIVE grade of style.ts */
    grade?: { params: GradeParams; bloom: BloomSpec };
    /** screen-space in-scattering (runtime/inscatter.ts); absent = none, the scene target keeps no depth texture */
    inscatter?: InScatterOptions;
    /** bloom input ceiling, linear luminance (look.bloomClamp); absent = no clamp, the stock high pass */
    bloomCeiling?: number;
  },
): PostChain {
  const rt = new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    samples,
    ...(opts.inscatter ? { depthTexture: new THREE.DepthTexture(width, height) } : {}),
  });
  const composer = new EffectComposer(renderer, rt);
  composer.setPixelRatio(1);
  composer.setSize(width, height);
  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);
  let inscatter: InScatterPass | null = null;
  if (opts.inscatter) {
    const lights: THREE.Light[] = [];
    scene.traverse((o) => {
      if ((o as THREE.Light).isLight) lights.push(o as THREE.Light);
    });
    inscatter = new InScatterPass(scene, camera, lights, width, height, opts.inscatter);
    composer.addPass(inscatter.captureDepth());
  }
  let ao: GTAOPass | null = null;
  if (opts.ao) {
    // half-resolution AO keeps the CPU (SwiftShader) cost acceptable; radius in metres (contact + corner darkening)
    ao = new GTAOPass(scene, camera, Math.round(width / 2), Math.round(height / 2));
    ao.updateGtaoMaterial({ radius: 0.45, distanceExponent: 1.4, thickness: 1.2, scale: 1.0, samples: 12, distanceFallOff: 1.0 });
    ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
    ao.blendIntensity = 0.9;
    composer.addPass(ao);
  }
  if (inscatter) composer.addPass(inscatter);
  let dof: BokehPass | null = null;
  if (opts.dof) {
    dof = new BokehPass(scene, camera, { focus: 3, aperture: 0, maxblur: 0.012 });
    dof.enabled = false;
    composer.addPass(dof);
  }
  const bloomSpec = opts.grade?.bloom ?? grade.bloom;
  const bloom = new UnrealBloomPass(new THREE.Vector2(width / 2, height / 2), bloomSpec.strength, bloomSpec.radius, bloomSpec.threshold);
  // bloom model 'excess' (grade 1.1.0+): the Cycles Glare definition — the luminance above the threshold, at
  // strength ÷ the UnrealBloom composite gain (src/core/look/grade.ts BloomSpec). 'unreal' keeps the pass as is.
  const excess = 'model' in bloomSpec && bloomSpec.model === 'excess';
  const bloomScale = excess ? 1 / UNREAL_BLOOM_GAIN : 1;
  const ceiling = opts.bloomCeiling && opts.bloomCeiling > 0 ? opts.bloomCeiling : 0;
  if (excess || ceiling) {
    bloom.materialHighPassFilter.fragmentShader = ceiling ? (excess ? EXCESS_HIGH_PASS_CLAMPED : UNREAL_HIGH_PASS_CLAMPED) : EXCESS_HIGH_PASS;
    if (ceiling) (bloom.highPassUniforms as Record<string, THREE.IUniform>).uCeiling = { value: ceiling };
    bloom.materialHighPassFilter.needsUpdate = true;
  }
  bloom.strength = bloomSpec.strength * bloomScale;
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  const gradePass = new ShaderPass(ArchiveGradeShader);
  gradePass.uniforms.uResolution.value.set(width, height);
  if (opts.grade) {
    const p = opts.grade.params;
    const u = gradePass.uniforms;
    u.uGrain.value = p.grain;
    u.uVignette.value = p.vignette;
    u.uCA.value = p.chromaticAberration;
    u.uSaturation.value = p.saturation;
    u.uContrast.value = p.contrast;
    u.uShadowTint.value = new THREE.Vector3(...p.shadowTint);
    u.uHighlightTint.value = new THREE.Vector3(...p.highlightTint);
    u.uDistortion.value = p.distortion;
  }
  composer.addPass(gradePass);
  if (opts.ungraded) gradePass.enabled = false;
  if (opts.raw) {
    // parity measurements: the rendered scene after tone mapping only (no bloom, no archive grade)
    bloom.enabled = false;
    gradePass.enabled = false;
  }
  return {
    composer,
    gradePass,
    bloom,
    ao,
    dof,
    setScene(s, c) {
      renderPass.scene = s;
      renderPass.camera = c;
    },
    setFocus(distance, aperture) {
      if (!dof) return;
      dof.enabled = aperture > 1e-5;
      const u = dof.uniforms as Record<string, THREE.IUniform>;
      u.focus.value = distance;
      u.aperture.value = aperture;
    },
    dispose() {
      composer.dispose();
      rt.dispose();
      ao?.dispose();
      inscatter?.dispose();
      dof?.dispose();
      bloom.dispose();
    },
    render(frame, c) {
      gradePass.uniforms.uFrame.value = frame;
      gradePass.uniforms.uFlash.value = c.flash;
      gradePass.uniforms.uGlitch.value = c.glitch;
      gradePass.uniforms.uFade.value = c.fade;
      bloom.strength = (bloomSpec.strength + c.flash * 1.5) * bloomScale;
      composer.render();
    },
  };
}
