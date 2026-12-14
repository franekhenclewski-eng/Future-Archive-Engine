/**
 * Apply a resolved look (src/core/look) to a built shot in the Three.js runtime: the lighting rig, the ambient and
 * environment policy, the atmosphere profile and the camera/grade settings the post chain reads.
 *
 * Only called when the payload carries a look (spec `look`): productions without one never reach this file, so
 * their frames are unchanged. Everything added here is an ordinary Three.js light, fog or effect object, so the
 * scene contract carries the lights and fog to Cycles exactly as drawn (describe.ts); particles and shaft cones
 * are Three.js-only stand-ins for the volume Cycles renders (docs/ATMOSPHERE.md). A falloff model (look.falloff,
 * src/core/look/falloff.ts) changes the set's point/spot lights' decay, range and intensity; the contract exports
 * the changed values, so Cycles follows.
 */
import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import type { BuildContext } from './context.js';
import { resolveRig, type ResolvedLight } from '../../../core/look/lighting.js';
import type { ResolvedLook } from '../../../core/look/index.js';
import { kelvinToRgb } from '../../../core/look/color.js';
import { falloffAdjustment } from '../../../core/look/falloff.js';
import { particleField, type ParticleField } from './atmosphere.js';

export interface AppliedLook {
  /** per frame, after the set's updaters: environment scale, ambient occlusion factor, fog, particles */
  update(t: number): void;
  lights: THREE.Light[];
  /** the rig's Three.js ambient occlusion factor (1 without a rig): every hemisphere light carries it */
  occlusion: number;
}

let rectLibReady = false;

function shaft(l: ResolvedLight, strength: number): THREE.Mesh {
  const from = new THREE.Vector3(...l.position);
  const to = new THREE.Vector3(...l.target);
  const len = from.distanceTo(to) * 1.4;
  const radius = Math.tan(l.angle ?? 0.5) * len;
  const geo = new THREE.ConeGeometry(radius, len, 32, 1, true);
  geo.translate(0, -len / 2, 0); // apex at the light
  const mat = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(...l.color) }, uStrength: { value: strength * 0.05 }, uLen: { value: len } },
    vertexShader: /* glsl */ `varying float vAlong; varying vec3 vN; varying vec3 vV;
      void main(){ vAlong = -position.y; vec4 mv = modelViewMatrix*vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }`,
    fragmentShader: /* glsl */ `uniform vec3 uColor; uniform float uStrength, uLen; varying float vAlong; varying vec3 vN; varying vec3 vV;
      void main(){ float edge = pow(abs(dot(normalize(vN), normalize(vV))), 2.0); float fall = 1.0 - smoothstep(0.0, uLen, vAlong);
        gl_FragColor = vec4(uColor * uStrength * edge * fall, 1.0); }`,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });
  const m = new THREE.Mesh(geo, mat);
  m.name = `look-shaft-${l.id}`;
  m.userData.exportNote = 'light shaft (Cycles: volume scattering)';
  m.position.copy(from);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), to.clone().sub(from).normalize());
  return m;
}

/** Install the look's rig, ambient, environment scale and atmosphere into the shot. `camera` is the camera at t = 0. */
export function applyLook(ctx: BuildContext, look: ResolvedLook, camera: THREE.Vector3): AppliedLook {
  const scene = ctx.scene;
  const setLights: THREE.Light[] = [];
  const setHemis: THREE.HemisphereLight[] = [];
  scene.traverse((o) => {
    if ((o as THREE.HemisphereLight).isHemisphereLight) setHemis.push(o as THREE.HemisphereLight);
    else if ((o as THREE.Light).isLight) setLights.push(o as THREE.Light);
  });
  const rig = look.lighting;
  const envScale = rig?.environment ?? 1;
  const occlusion = rig?.ambient.threejsOcclusion ?? 1;
  const added: THREE.Light[] = [];
  let subject = new THREE.Vector3(0, 0, 0);
  if (look.subject !== undefined) subject = ctx.anchor(look.subject);
  else if (ctx.shot.characters[0]) subject = ctx.anchor(`@${ctx.shot.characters[0].cast}.feet`);
  else if (ctx.shot.camera.rig.type === 'static') subject = ctx.anchor(ctx.shot.camera.rig.target).setY(0);

  // set-light falloff model: decay/range now, the intensity factor every frame (with the environment scale)
  const falloffScale = new Map<THREE.Light, number>();
  if (look.falloff) {
    const ref = subject.clone().setY(subject.y + look.falloff.referenceHeight);
    for (const l of setLights) {
      const p = l as THREE.PointLight | THREE.SpotLight;
      if (!(p as THREE.PointLight).isPointLight && !(p as THREE.SpotLight).isSpotLight) continue;
      const adj = falloffAdjustment(look.falloff, { decay: p.decay, distance: p.distance }, p.getWorldPosition(new THREE.Vector3()).distanceTo(ref));
      p.decay = adj.decay;
      p.distance = adj.distance;
      if (adj.intensityScale !== 1) falloffScale.set(p, adj.intensityScale);
    }
  }
  if (rig) {
    for (const l of resolveRig(rig, [subject.x, subject.y, subject.z], [camera.x, camera.y, camera.z])) {
      let light: THREE.Light;
      if (l.type === 'spot') {
        const s = new THREE.SpotLight(new THREE.Color(...l.color), l.intensity, 0, l.angle, l.penumbra, 2);
        s.target.position.set(...l.target);
        scene.add(s.target);
        light = s;
      } else if (l.type === 'point') light = new THREE.PointLight(new THREE.Color(...l.color), l.intensity, 0, 2);
      else if (l.type === 'directional') {
        const d = new THREE.DirectionalLight(new THREE.Color(...l.color), l.intensity);
        d.target.position.set(...l.target);
        scene.add(d.target);
        const sc = d.shadow.camera as THREE.OrthographicCamera;
        [sc.left, sc.right, sc.top, sc.bottom, sc.far] = [-8, 8, 8, -8, 40];
        light = d;
      } else {
        if (!rectLibReady) {
          RectAreaLightUniformsLib.init();
          rectLibReady = true;
        }
        const r = new THREE.RectAreaLight(new THREE.Color(...l.color), l.intensity, l.width, l.height);
        r.lookAt(...l.target);
        light = r;
      }
      light.position.set(...l.position);
      if (l.type === 'rect') light.lookAt(...l.target);
      light.name = l.id;
      light.userData.lightGroup = l.role;
      light.userData.radius = l.radius;
      light.castShadow = l.castShadow;
      if (l.castShadow && 'shadow' in light) {
        const sh = (light as THREE.SpotLight).shadow;
        sh.mapSize.setScalar(ctx.payload.quality.shadowMapSize);
        sh.bias = -0.0003;
        sh.normalBias = 0.02;
        sh.radius = 1 + l.radius * 12;
      }
      scene.add(light);
      added.push(light);
    }
    const sky = kelvinToRgb(rig.ambient.kelvin);
    const amb = new THREE.HemisphereLight(new THREE.Color(...sky), new THREE.Color(...sky.map((c) => c * rig.ambient.ground)), rig.ambient.illuminance * occlusion);
    amb.name = 'look-ambient';
    amb.userData.lightGroup = 'ambient';
    scene.add(amb);
    const shafts = (look.atmosphere?.shafts ?? 0) * (ctx.payload.experiment?.shaftScale ?? 1);
    if (shafts > 0) for (const l of resolveRig(rig, [subject.x, subject.y, subject.z], [camera.x, camera.y, camera.z])) if (l.type === 'spot') scene.add(shaft(l, shafts));
  }

  // atmosphere: the profile's fog replaces the set's (re-asserted every frame: set updaters may animate their own)
  const atm = look.atmosphere;
  const fog = atm?.fog ? new THREE.FogExp2(new THREE.Color(atm.fog.color), atm.fog.density) : null;
  if (fog) scene.fog = fog;
  const fields: ParticleField[] = [];
  for (const [i, p] of (atm?.particles ?? []).entries()) {
    const box = new THREE.Box3(new THREE.Vector3(subject.x - p.box[0], subject.y, subject.z - p.box[2]), new THREE.Vector3(subject.x + p.box[0], subject.y + p.box[1] * 2, subject.z + p.box[2]));
    const field = particleField({ count: Math.round(p.count * ctx.payload.quality.particles), box, mode: p.mode, color: p.color, size: p.size, seed: ctx.payload.seed * 31 + i, opacity: p.opacity });
    field.points.name = `look-particles-${i}`;
    scene.add(field.points);
    fields.push(field);
  }

  // the set's lights: scaled by the rig's environment factor. Updaters may rewrite an intensity each frame (then the
  // new value is the base) or leave it (then the base is what it was before the last scaling).
  const base = new Map<THREE.Light, { base: number; written: number }>();
  const scaleLight = (l: THREE.Light, k: number) => {
    const rec = base.get(l);
    const b = rec && l.intensity === rec.written ? rec.base : l.intensity;
    l.intensity = b * k;
    base.set(l, { base: b, written: l.intensity });
  };
  return {
    lights: added,
    occlusion,
    update(t: number) {
      if (envScale !== 1 || falloffScale.size) for (const l of setLights) scaleLight(l, envScale * (falloffScale.get(l) ?? 1));
      if (envScale !== 1 || occlusion !== 1) for (const h of setHemis) scaleLight(h, envScale * occlusion);
      if (fog) scene.fog = fog;
      for (const f of fields) f.update(t, 1, 0);
    },
  };
}

/** Tone mapping of a look's view transform (null = the production default, ACES Filmic). */
export function toneMappingOf(look: ResolvedLook | undefined): THREE.ToneMapping | null {
  const v = look?.grade?.view;
  return v === 'agx' ? THREE.AgXToneMapping : v === 'neutral' ? THREE.NeutralToneMapping : null;
}
