/**
 * Scene contract — the renderer-neutral, fully resolved description of one shot.
 *
 * The production spec (schema.ts) is the creative source of truth. It names environments, anchors, cast ids and
 * actions. A render backend needs the *resolved* scene: world-space camera per frame, the lights as they are at
 * each frame, the static set geometry, and every character's identity and root motion. The Three.js runtime
 * resolves all of that while it builds a shot; `FAE.sample()` / `FAE.exportSet()` read it back out, and the
 * cycles engine writes it to `scene.json` for Blender. One creative definition, one resolution, two renderers.
 *
 * Coordinates are the runtime's: metres, Y up, characters face +Z at heading 0. Each backend converts.
 *
 * Versioning: CONTRACT_VERSION is SemVer. Add optional fields → MINOR; change or remove a field → MAJOR, and the
 * Blender adapter (src/engines/cycles/blender/render_contract.py) checks the major before reading.
 */
import { z } from 'zod';
import { Vec3 } from './schema.js';

export const SCENE_CONTRACT_VERSION = '2.1.0';

/** Costume systems the cinematic (Blender) character builder implements. */
export const CINEMATIC_SYSTEMS = ['sealed-suit'] as const;
/** Presets of the sealed-suit system (palette, modules, marking light): src/engines/cycles/blender/costume.py ROLES. */
export const SEALED_SUIT_PRESETS = ['researcher', 'operator', 'security'] as const;
export const SEALED_SUIT_HELMETS = ['dome', 'halo', 'slot'] as const;

/**
 * The cinematic build of a character: what the Blender character builder needs on top of the shared definition
 * (height comes from CharacterDef.height, so both backends agree on it). Optional on a CharacterDef: a character
 * without it can only be rendered by the Three.js backend, and the validator says so.
 */
export const CinematicCharacter = z.object({
  system: z.enum(CINEMATIC_SYSTEMS),
  /** Version of the costume system the look was approved with; the builder refuses an unknown major. */
  systemVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
  /** MakeHuman macro parameters 0..1 (body shape only; the builder scales the rig to CharacterDef.height). */
  body: z.object({
    gender: z.number().min(0).max(1),
    muscle: z.number().min(0).max(1),
    weight: z.number().min(0).max(1),
    proportions: z.number().min(0).max(1).default(0.5),
  }),
  preset: z.enum(SEALED_SUIT_PRESETS),
  helmet: z.enum(SEALED_SUIT_HELMETS),
  /** Chest/back marking text; the preset's default when omitted. */
  marking: z.string().max(24).optional(),
  /**
   * Since 1.5.0: the body is a generated one (internal Stage 2 body generator, global stage 3; `mh-skeletal`) instead
   * of the MakeHuman macro build from `body`. Set only by the pipeline from a cast member's `body` (never written in
   * the library): the builder appends rig and body from `blend` and dresses them with the same costume.
   * docs/character-system/GENERATED_BODIES_IN_PRODUCTION.md.
   */
  generated: z
    .object({
      /** Repo-relative path of the character spec the body was generated from. */
      spec: z.string().min(1),
      /** Generation request hash (equal requests build equal geometry) and the generator that built it. */
      requestHash: z.string().regex(/^[0-9a-f]{16}$/),
      generator: z.string().min(1),
      /** Path of the saved rig + body (`body.blend`), relative to the repository root when inside it. */
      blend: z.string().min(1),
    })
    .strict()
    .optional(),
});
export type CinematicCharacter = z.infer<typeof CinematicCharacter>;

const Quat = z.tuple([z.number(), z.number(), z.number(), z.number()]);

export const CameraSample = z.object({
  position: Vec3,
  /** World orientation (x, y, z, w); the camera looks down its local -Z, Y up. */
  quaternion: Quat,
  /** Vertical field of view in degrees. */
  fovDeg: z.number().positive(),
  near: z.number().positive(),
  far: z.number().positive(),
  /** Focus distance in metres when depth of field is on, else null. */
  focus: z.number().positive().nullable(),
  fStop: z.number().positive(),
});
export type CameraSample = z.infer<typeof CameraSample>;

export const LightSample = z.object({
  /** Stable id within the shot (traversal order of the built scene). */
  id: z.string(),
  type: z.enum(['point', 'spot', 'directional', 'rect', 'hemisphere']),
  color: Vec3,
  /** Three.js intensity in its own units (candela for point/spot, lux for directional, nits for rect). */
  intensity: z.number(),
  position: Vec3,
  /** Unit direction the light points (spot/directional/rect). */
  direction: Vec3.optional(),
  /** Point/spot range cut-off in metres (0 = none). Cycles' lamps have no range (falloff contract, src/core/look/falloff.ts). */
  distance: z.number().optional(),
  /**
   * Since 1.4.0: point/spot distance-decay exponent as the Three.js light uses it. Cycles' lamps always fall off with
   * exponent 2; the adapter reports every light it cannot reproduce (render report `falloff`). Absent = 2.
   */
  decay: z.number().min(0).optional(),
  /** Spot cone half-angle in radians and penumbra 0..1. */
  angle: z.number().optional(),
  penumbra: z.number().optional(),
  /** Rect area size in metres. */
  width: z.number().optional(),
  height: z.number().optional(),
  /** Hemisphere ground colour. */
  groundColor: Vec3.optional(),
  castShadow: z.boolean(),
  /** Since 1.2.0: light group of a look rig light (key, fill, rim, …, ambient); absent = the set's own light. */
  group: z.string().optional(),
  /** Since 1.2.0: source radius in metres (shadow softness); absent = the adapter's default. */
  radius: z.number().min(0).optional(),
});
export type LightSample = z.infer<typeof LightSample>;

export const FrameSample = z.object({
  frame: z.number().int().min(0),
  camera: CameraSample,
  lights: z.array(LightSample),
  /** Tone-mapping exposure (lighting.exposure × post.exposure). */
  exposure: z.number(),
  /** Scene background / fog colour and fog density (exponential fog; 0 = none). */
  background: Vec3,
  fogDensity: z.number().min(0),
  /**
   * Since 1.1.0: diffuse light of the Three.js environment probe (image-based ambient), as a uniform world radiance
   * in linear RGB. A backend adds it to its world light; absent when the quality profile has no probe.
   */
  ambientProbe: Vec3.optional(),
});
export type FrameSample = z.infer<typeof FrameSample>;

const SolePoint = z.tuple([z.number(), z.number()]);

/**
 * One sample of a character's locomotion plan (src/engines/character/gait sampleAt(plan, f / fps, 'identity')), in the
 * runtime's coordinates. Since 2.0.0 it replaces the root `track`: Blender draws the plan, it plans nothing.
 */
export const LocomotionFrame = z.object({
  /** frame (fractional for a motion-blur subframe) */
  f: z.number().min(0),
  root: Vec3,
  /** radians, unwrapped (continuous); facing (sin h, 0, cos h) */
  heading: z.number(),
  /** hip centre minus root (world, includes the acting offsets); yaw relative to the heading; list about forward */
  pelvis: z.object({ offset: Vec3, yaw: z.number(), list: z.number() }),
  feet: z.record(
    z.enum(['L', 'R']),
    z.object({
      /** sole frame: origin = the ankle projected onto the sole plane; quaternion [x, y, z, w] */
      sole: z.object({ origin: Vec3, quat: Quat }),
      /** toe angle relative to the foot (rad, > 0 = toes up) */
      toe: z.number(),
      ankleTarget: Vec3,
      phase: z.enum(['HS', 'FF', 'HO', 'swing', 'stand']),
      contact: z.array(z.enum(['heel', 'ball', 'tip'])),
      reason: z.enum(['out-of-reach', 'turn-step', 'authored-step', 'settle', 'kneel-transition', 'start-step']).optional(),
    }),
  ),
  /** upper-body walk cycle (cycles; 1 cycle = 2 steps, a left heel strike at an integer) */
  cyclePhase: z.number(),
  speed: z.number().min(0),
  walking: z.boolean(),
  /** Since 2.1.0: how much of the upper body's motion is that of a run (0 to 1, smooth over a change of gait; absent: a walk) */
  pace: z.number().min(0).max(1).optional(),
  /** the character sits: its pelvis rests on the seat, its feet are on the seated footprints (absent: it does not) */
  seated: z.literal(true).optional(),
  /** how much of the body the seat carries (1: it sits; less while it sits down or gets up; absent: none) */
  seat: z.number().min(0).max(1).optional(),
  /** forward lean of the trunk over the feet while it sits down or gets up (rad; absent: none) */
  lean: z.number().min(0).optional(),
});
export type LocomotionFrame = z.infer<typeof LocomotionFrame>;

/** The drawer geometry the plan was built for (gait/types.ts DrawerGeometry): what Blender's rig must match. */
export const LocomotionGeometry = z.object({
  leg: z.object({ hipHeight: z.number().positive(), hipHalfWidth: z.number().positive(), thigh: z.number().positive(), shin: z.number().positive() }),
  foot: z.object({
    ankle: z.number().positive(),
    heelPivot: SolePoint,
    mtp: SolePoint,
    ball: SolePoint,
    tip: SolePoint,
    halfWidth: z.number().positive(),
    toeLimit: z.number().positive(),
    envelope: z.object({ foot: z.array(SolePoint), toe: z.array(SolePoint) }),
    source: z.enum(['procedural', 'measured', 'estimated', 'procedural-fallback']),
  }),
});

export const ContractLocomotion = z.object({
  version: z.literal('2.0.0'),
  drawer: z.literal('identity'),
  /** plan samples per frame: 1, or more when the shot has motion blur (keys on subframes) */
  samplesPerFrame: z.number().int().min(1).max(16),
  frames: z.array(LocomotionFrame),
  geometry: LocomotionGeometry,
});
export type ContractLocomotion = z.infer<typeof ContractLocomotion>;

export const ResolvedAction = z.object({
  type: z.string(),
  start: z.number().min(0),
  end: z.number().min(0).optional(),
  /** World-space points (walk path, reach/look target), resolved from anchors. */
  path: z.array(Vec3).optional(),
  target: Vec3.optional(),
  speed: z.number().positive().optional(),
  intensity: z.number().min(0).max(1).optional(),
});

export const ContractCharacter = z.object({
  cast: z.string(),
  characterId: z.string(),
  /** sha256 (16 hex) of the full character definition: equal hashes = the same character. */
  identityHash: z.string().regex(/^[0-9a-f]{16}$/),
  height: z.number().positive(),
  gait: z.number().positive(),
  cinematic: CinematicCharacter,
  holding: z.string(),
  /** Since 1.3.0: tablet grip named by the spec (character/interaction.ts); absent = the adapter's legacy grip (carry). */
  grip: z.enum(['read', 'carry']).optional(),
  actions: z.array(ResolvedAction),
  /** Since 2.0.0: the locomotion plan, sampled per frame (replaces the 1.x root `track`). */
  locomotion: ContractLocomotion,
});
export type ContractCharacter = z.infer<typeof ContractCharacter>;

export const RenderProfileSpec = z.object({
  /** Fraction of the delivery resolution (1 = 1080×1920). */
  resolutionScale: z.number().min(0.1).max(1),
  samples: z.number().int().min(1).max(4096),
  /** Adaptive-sampling noise threshold (0 = off). */
  adaptiveThreshold: z.number().min(0).max(1),
  denoise: z.boolean(),
  /** Volumetric haze (the largest single cost, measured). */
  volumetrics: z.boolean(),
  /** Cycles volume step rate (higher = faster, coarser). */
  volumeStepRate: z.number().min(0.01).max(100),
  maxBounces: z.number().int().min(0).max(32),
  /** Motion blur on/off (shutter in frames). */
  motionBlur: z.boolean(),
  /** Persistent data: keep the built scene between frames (faster animation renders). */
  persistentData: z.boolean(),
  /** A new sampling-noise pattern every frame (Cycles animated seed). Absent = off, the behaviour before Part 4. */
  animatedSeed: z.boolean().optional(),
});
export type RenderProfileSpec = z.infer<typeof RenderProfileSpec>;

export const SceneContract = z.object({
  contractVersion: z.literal(SCENE_CONTRACT_VERSION),
  project: z.string(),
  shot: z.string(),
  fps: z.number().int().positive(),
  /** Frames to render: 0 .. frames-1 (editorial frames + transition handle). */
  frames: z.number().int().positive(),
  /** Delivery resolution before the profile's scale. */
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  environment: z.object({
    template: z.string(),
    params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])),
    /** GLB of the static set (environment + props, no characters, no lights) at `setFrame`, relative to the contract file. */
    setFile: z.string(),
    /** content hash of the GLB, independent of its buffer layout (cycles/resume.ts glbContentHash) */
    setSha256: z.string(),
    setFrame: z.number().int().min(0),
    space: z.enum(['interior', 'exterior']),
    /** Since 1.1.0: what the set export changed because glTF cannot carry it (custom shaders): objects drawn with a
     *  substitute material, and objects left out (fake atmospherics the backend makes natively). */
    exportNotes: z.object({ substituted: z.array(z.string()), skipped: z.array(z.string()) }).optional(),
  }),
  lighting: z.object({ preset: z.string(), intent: z.string().optional() }),
  /**
   * Post-processing of the shared grade (src/core/style.ts `grade`) that a backend must reproduce so the same
   * radiance looks the same: bloom (threshold on scene-linear radiance before exposure). Since 1.1.0; absent = none.
   * The per-frame flash boost of the Three.js bloom is not carried.
   */
  post: z.object({ bloom: z.object({ strength: z.number().min(0), radius: z.number().min(0).max(1), threshold: z.number().min(0) }) }).optional(),
  /**
   * Since 1.2.0: the shot's look (spec `look`, src/core/look) as the backend needs it; absent = the production
   * behaviour of 1.1.0 (AgX Medium High Contrast, every light shadowing, archive bloom).
   *   view           view transform: legacy (AgX MHC, ACES pre-scale), agx (AgX base, no pre-scale), neutral (Khronos)
   *   shadowPolicy   cast-shadow: a light shadows only when castShadow is set (as in Three.js); all: every light
   *   ambientScale   world light from hemisphere lights and the probe × this (undoes Three.js's occlusion factor)
   *   atmosphere     volume anisotropy and density multiplier
   *   shutter        motion blur shutter in frames (0 = off)
   *   grade          display-referred grade + lens for the shared post stage (cycles/grade-stage.ts)
   */
  look: z
    .object({
      refs: z.record(z.string(), z.string()),
      view: z.enum(['legacy', 'agx', 'neutral']),
      shadowPolicy: z.enum(['cast-shadow', 'all']),
      ambientScale: z.number().positive(),
      atmosphere: z.object({ anisotropy: z.number().min(-1).max(1), densityScale: z.number().min(0) }).optional(),
      shutter: z.number().min(0).max(1),
      grade: z
        .object({
          saturation: z.number(),
          contrast: z.number(),
          shadowTint: Vec3,
          highlightTint: Vec3,
          vignette: z.number(),
          grain: z.number(),
          chromaticAberration: z.number(),
          distortion: z.number(),
        })
        .optional(),
    })
    .optional(),
  /** One sample per rendered frame. */
  samples: z.array(FrameSample),
  characters: z.array(ContractCharacter),
  profile: z.object({ name: z.string(), spec: RenderProfileSpec }),
  /** cpu | gpu:<backend> | auto (the adapter picks; the choice is recorded in its report). */
  device: z.string(),
  seed: z.number().int(),
});
export type SceneContract = z.infer<typeof SceneContract>;
