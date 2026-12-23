/**
 * Production specification schema — the single contract between modules.
 *
 * Story Engine  → writes a ProductionSpec (projects/<id>/project.json)
 * Scene Engine  → reads shots[].environment/props/characters/camera/lighting/tracks
 * Audio Engine  → reads shots[].narration/audio + music
 * Editor        → reads shots[].overlays/transitionOut + captions
 * Quality       → reads format + everything above to verify the output
 *
 * All times inside a shot are shot-local seconds (0 = first frame of the shot).
 * Absolute times are derived exclusively by src/core/timeline.ts.
 */
import { z } from 'zod';
import { DELIVERY_COLORS } from './delivery.js';

export const SCHEMA_VERSION = 1;

/** The opt-in metadata of a film (spec `delivery.metadata`): the `fae_*` MP4 tags, versioned. */
export const DELIVERY_METADATA = ['fae-tags@1.0.0'] as const;
export type DeliveryMetadata = (typeof DELIVERY_METADATA)[number];

/** Files a spec may ask for beside the film (`delivery.outputs`): encode presets (src/lib/media/encoding.ts). */
export const DELIVERY_OUTPUTS = ['master-prores@1.0.0', 'hevc@1.0.0'] as const;
export type DeliveryOutput = (typeof DELIVERY_OUTPUTS)[number];

export const Vec3 = z.tuple([z.number(), z.number(), z.number()]);
export type Vec3 = z.infer<typeof Vec3>;

/** A point in a scene: explicit coordinates or a named anchor exposed by the environment/catalog. */
export const PointRef = z.union([Vec3, z.string().min(1)]);
export type PointRef = z.infer<typeof PointRef>;

export const EasingName = z.enum(['linear', 'easeInQuad', 'easeOutQuad', 'easeInOutQuad', 'easeInCubic', 'easeOutCubic', 'easeInOutCubic', 'easeInOutSine', 'easeOutExpo', 'easeInExpo', 'step']);
export type EasingName = z.infer<typeof EasingName>;

/** Keyframe: [time, value] or [time, value, easing used to arrive at this key]. */
export const Keyframe = z.union([z.tuple([z.number().min(0), z.number()]), z.tuple([z.number().min(0), z.number(), EasingName])]);
export type Keyframe = z.infer<typeof Keyframe>;
export const Track = z.array(Keyframe).min(1);
export type Track = z.infer<typeof Track>;

export const Beat = z.enum(['hook', 'setup', 'development', 'escalation', 'climax', 'resolution']);
export type Beat = z.infer<typeof Beat>;

export const ShotSize = z.enum(['extreme-wide', 'wide', 'medium-wide', 'medium', 'medium-close', 'close', 'extreme-close', 'insert', 'pov']);

// ---------------------------------------------------------------- camera
const CameraFrame = z.object({ position: PointRef, target: PointRef });

export const CameraRig = z.discriminatedUnion('type', [
  z.object({ type: z.literal('static'), position: PointRef, target: PointRef }),
  z.object({
    type: z.literal('dolly'),
    from: CameraFrame,
    to: CameraFrame,
    easing: EasingName.default('easeInOutCubic'),
  }),
  z.object({
    type: z.literal('orbit'),
    center: PointRef,
    radius: z.number().positive(),
    height: z.number(),
    fromAngle: z.number(),
    toAngle: z.number(),
    targetHeight: z.number().default(1.2),
    easing: EasingName.default('easeInOutSine'),
  }),
  z.object({
    type: z.literal('track'),
    subject: z.string(),
    offset: Vec3,
    targetOffset: Vec3.default([0, 1.4, 0]),
    lag: z.number().min(0).max(1).default(0.15),
  }),
  z.object({
    type: z.literal('crane'),
    from: CameraFrame,
    to: CameraFrame,
    easing: EasingName.default('easeInOutSine'),
  }),
  z.object({
    type: z.literal('pov'),
    subject: z.string(),
    lookAt: PointRef,
  }),
]);
export type CameraRig = z.infer<typeof CameraRig>;

export const CameraSpec = z.object({
  size: ShotSize,
  /** Focal length in mm, vertical-axis full-frame equivalent (see docs/CAMERA.md). */
  lens: z.number().min(12).max(200),
  rig: CameraRig,
  /** 0 = locked tripod, 1 = strong documentary handheld. */
  handheld: z.number().min(0).max(1).default(0),
  /** Dutch roll in degrees, used sparingly for unease. */
  roll: z.number().min(-20).max(20).default(0),
  /**
   * Depth of field. Omitted = automatic (shallow on close/medium-close sizes, focused on the rig target).
   * fStop: aperture (smaller = shallower). focus: point or target to keep sharp (rack focus follows it).
   */
  fStop: z.number().min(1).max(22).optional(),
  focus: PointRef.optional(),
  dof: z.enum(['auto', 'on', 'off']).default('auto'),
});
export type CameraSpec = z.infer<typeof CameraSpec>;

// ---------------------------------------------------------------- scene content
export const PropPlacement = z.object({
  id: z.string().min(1),
  asset: z.string().min(1),
  at: PointRef,
  rotationY: z.number().default(0),
  scale: z.number().positive().default(1),
  params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).default({}),
});
export type PropPlacement = z.infer<typeof PropPlacement>;

export const ActionClip = z.enum([
  'idle',
  'walk',
  'type',
  'reach',
  'look',
  'recoil',
  'stare',
  'crouch-inspect',
  // v2: object manipulation, device operation, reactions, transitions
  'operate', // two-handed panel work (target = panel point; hands are IK-placed)
  'press', // one deliberate button press with the index finger (target)
  'point', // point at something (target)
  'examine', // raise the held object (or cupped hands) to the face and turn it
  'write', // write on a held clipboard/tablet
  'listen', // hand to ear / headset
  'shield-eyes', // hand raised against a bright source
  'look-around', // scan the space
  'startle', // small involuntary flinch (lighter than recoil)
  'kneel', // one knee down (optional target to inspect)
  'turn', // turn the whole body to face the target, with stepping
  // v3: postures (a layer under the other actions: the legs sit while the arms type)
  'sit', // sit on a seat; target = the seat point (its height is the sitting surface), `at` = the floor under it or in front of it
]);
export const Expression = z.enum(['neutral', 'focus', 'concern', 'fear', 'awe', 'fatigue']);
export type Expression = z.infer<typeof Expression>;
export const HeldProp = z.enum(['none', 'flashlight', 'clipboard', 'tablet', 'sample-vial', 'scanner', 'wrench']);
export type HeldProp = z.infer<typeof HeldProp>;
export type ActionClip = z.infer<typeof ActionClip>;

/** Gait of a walk action, or of a part of it. */
export const Gait = z.enum(['walk', 'run']);

export const CharacterAction = z.object({
  clip: ActionClip,
  start: z.number().min(0),
  end: z.number().min(0).optional(),
  /** walk: path points; reach/look: target. */
  path: z.array(PointRef).optional(),
  target: PointRef.optional(),
  speed: z.number().positive().optional(),
  /**
   * walk: "run" to run at `speed` (locomotion 2). The character still starts and stops with walking steps, and its run needs
   * a level floor. Without it the action is a walk. Optional, no default: existing specs and their hashes are unchanged.
   */
  gait: Gait.optional(),
  /**
   * walk: changes of speed on the way, without a stop (locomotion 2): from path point `from` (an index into `path`) on,
   * the walk goes `speed` m/s; with `gait` "run" it runs from there on, without it it walks. Indices increase; the last point
   * is the arrival, so no speed starts there. Optional, no default: existing specs and their hashes are unchanged.
   */
  pace: z
    .array(z.object({ from: z.number().int().min(0), speed: z.number().positive(), gait: Gait.optional() }).strict())
    .min(1)
    .optional(),
  intensity: z.number().min(0).max(1).optional(),
  /** Facial expression while this action runs (visible only when the face is not covered). */
  expression: Expression.optional(),
});
export type CharacterAction = z.infer<typeof CharacterAction>;

export const CharacterPlacement = z.object({
  cast: z.string().min(1),
  at: PointRef,
  rotationY: z.number().default(0),
  holding: HeldProp.default('none'),
  /**
   * How a held tablet or clipboard is held (src/engines/character/interaction.ts): "read" on the palm in front of
   * the body, "carry" pinched by its top edge beside the thigh. Optional, no default: without it each renderer
   * keeps its legacy grip (Three.js read, Cycles carry), so existing specs and their hashes are unchanged.
   */
  grip: z.enum(['read', 'carry']).optional(),
  /** Resting facial expression for the shot. */
  expression: Expression.default('neutral'),
  actions: z.array(CharacterAction).default([]),
  /**
   * Framing intent, checked by the framing preflight and QC:
   *  required  — must be seen in the shot (when omitted; optional without a default so the spec hash is stable)
   *  optional  — may be in or out of frame
   *  offscreen — deliberately out of frame (present in the scene, e.g. for footsteps or a reflection)
   */
  framing: z.enum(['required', 'optional', 'offscreen']).optional(),
});
export type CharacterPlacement = z.infer<typeof CharacterPlacement>;

export const LightingSpec = z.object({
  preset: z.string().min(1),
  exposure: z.number().positive().default(1),
  /**
   * What the darkness or brightness of the shot is meant to be (omitted = normal). QC accepts a dark frame in a
   * low-key shot only while the subject still reads, and tolerates more clipped white in a high-key shot.
   * Optional without a default so that adding it does not change the hash (and approval) of existing specs.
   */
  intent: z.enum(['normal', 'low-key', 'high-key']).optional(),
});

// ---------------------------------------------------------------- audio
export const NarrationLine = z.object({
  /** Caption text exactly as displayed (digits, punctuation). */
  text: z.string().min(1),
  /** Optional pronunciation override for TTS ("2031" → "twenty thirty-one"). */
  spoken: z.string().min(1).optional(),
  /** Shot-local start time in seconds. */
  at: z.number().min(0),
  /** Per-line pace multiplier on top of voice.rate (e.g. 0.92 for a weighty line). */
  rate: z.number().min(0.7).max(1.3).optional(),
});
export type NarrationLine = z.infer<typeof NarrationLine>;

export const SfxCue = z.object({
  id: z.string().min(1),
  at: z.number().min(0),
  gain: z.number().default(0), // dB relative to library default
  duration: z.number().positive().optional(),
});
export type SfxCue = z.infer<typeof SfxCue>;

export const ShotAudio = z.object({
  ambience: z.array(z.string()).default([]),
  sfx: z.array(SfxCue).default([]),
  /** Music intensity 0..1 at the start of the shot; interpolated to the next shot. */
  musicIntensity: z.number().min(0).max(1).default(0.4),
  /** Automatically emit footstep SFX from walk cycles. */
  footsteps: z.boolean().default(true),
  /** Shot-local time at which the score is cut dead (climax). Music resumes in a later shot. */
  musicCut: z.number().min(0).optional(),
});

// ---------------------------------------------------------------- editorial
export const Overlay = z.object({
  kind: z.enum(['archive-header', 'location-card', 'timestamp', 'file-stamp', 'title-card', 'end-card']),
  text: z.string().default(''),
  sub: z.string().optional(),
  at: z.number().min(0),
  duration: z.number().positive(),
});
export type Overlay = z.infer<typeof Overlay>;

export const Transition = z.object({
  type: z.enum(['cut', 'dissolve', 'dip-to-black', 'dip-to-white']),
  duration: z.number().min(0).max(2).default(0),
});
export type Transition = z.infer<typeof Transition>;

/**
 * Look selection (src/core/look): versioned rendering components by exact reference `id@MAJOR.MINOR.PATCH` — a look
 * preset and/or individual lighting rig, atmosphere, camera and grade profiles. Production level and shot level; the
 * shot's fields win. Optional without a default: specs without it parse, hash and render exactly as before.
 */
export const LookSelection = z
  .object({
    preset: z.string().optional(),
    lighting: z.string().optional(),
    atmosphere: z.string().optional(),
    camera: z.string().optional(),
    grade: z.string().optional(),
    /** what the rig lights are placed around: an anchor, a target ("@cast") or coordinates; default the first character */
    subject: PointRef.optional(),
    /**
     * Three.js ambient occlusion factor in place of the rig's `threejsOcclusion` (docs/LIGHTING.md, calibration): a
     * number in (0, 1], or "set@<version>" for the measured value of the shot's environment
     * (src/core/look/occlusion.ts). Needs a lighting rig. Cycles is unaffected (its world light is occluded by the
     * geometry). No default.
     */
    ambientOcclusion: z.union([z.number().gt(0).lte(1), z.string().regex(/^set@\d+\.\d+\.\d+$/)]).optional(),
    /**
     * "unoccluded": the environment probe's 0.6 cap applies to the probe level before the Three.js ambient occlusion
     * factor, so the probe light exported to Cycles no longer grows by 1 / factor where the probe saturates (the bright
     * exterior; docs/LIGHTING.md "Environment probe cap"). Three.js' own render is unchanged. Needs a lighting rig.
     * Absent: the legacy cap (every existing production). No default.
     */
    probeCap: z.literal('unoccluded').optional(),
    /**
     * Light falloff model of the set's own point/spot lights (src/core/look/falloff.ts), `id@version`:
     * "physical@1.0.0" makes both renderers use 1/d² without range, matched to the authored light at the subject.
     * Absent: as authored (every existing production). No default.
     */
    falloff: z.string().optional(),
    /**
     * Bloom input clamp (src/core/look/bloom-clamp.ts), `id@version`: a ceiling on the luminance one pixel may feed
     * into the Three.js bloom, against the frame flicker of an aliased sub-pixel glint. Cycles is unchanged.
     * Absent: no clamp (every existing production). No default.
     */
    bloomClamp: z.string().optional(),
    /**
     * Three.js in-scattering strength for this shot (decision D4; runtime/inscatter.ts): replaces the atmosphere
     * profile's `inscatter`. 0 turns the pass off. Needs an atmosphere profile. Experimental: validate it against
     * Cycles (`lookref --inscatter=<k>`) and record the check (docs/ATMOSPHERE.md). Absent: the profile's value
     * (none in every published profile). No default.
     */
    inscatter: z.number().min(0).max(2).optional(),
  })
  .strict();
export type LookSelection = z.infer<typeof LookSelection>;

/**
 * Shot QC checks a spec may declare intentional (shot.qc.intentional): measurements that can be a choice. The hard
 * failures (blank, corrupt, missing texture) and duplicated frames are never declarable.
 */
export const QC_DECLARABLE_CHECKS = ['clipping', 'exposure-jump', 'shimmer', 'popping', 'fireflies', 'grain', 'colour-shift', 'focus', 'silhouette'] as const;
export type QcDeclarableCheck = (typeof QC_DECLARABLE_CHECKS)[number];

export const ShotSpec = z.object({
  id: z.string().regex(/^S\d{2}$/),
  beat: Beat,
  duration: z.number().min(0.5).max(15),
  description: z.string().min(10),
  environment: z.object({
    template: z.string().min(1),
    params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).default({}),
  }),
  props: z.array(PropPlacement).default([]),
  characters: z.array(CharacterPlacement).default([]),
  camera: CameraSpec,
  lighting: LightingSpec,
  /** Animated controls, e.g. "device.intensity", "lab.power", "post.flash". */
  tracks: z.record(z.string(), Track).default({}),
  narration: z.array(NarrationLine).default([]),
  audio: ShotAudio.prefault({}),
  overlays: z.array(Overlay).default([]),
  transitionOut: Transition.default({ type: 'cut', duration: 0 }),
  /**
   * Render backend for this shot (omitted = the configured default, Three.js). "cycles" asks for the Blender/Cycles
   * backend; it is used only when that backend is switched on (config/render.json or FAE_CYCLES=1), otherwise the
   * shot falls back to Three.js with a warning. Optional without a default so existing spec hashes are unchanged.
   */
  render: z.object({ backend: z.enum(['threejs', 'cycles']).optional() }).optional(),
  /** Look components for this shot (see LookSelection); overrides the production's `look`. */
  look: LookSelection.optional(),
  /**
   * Shot QC declarations (internal Stage 1 decision D6, global stage 1; docs/SHOT_QC.md "Declared intentional
   * effects"): an effect the shot asks for on purpose — a lens flare, a blinking light, a strobe — that a detector
   * would otherwise report as a defect. Each names what the effect is, why, which checks it affects (only the
   * measurable checks in QC_DECLARABLE_CHECKS: a hard failure can never be declared), and optionally when (seconds
   * within the shot) and where (normalised frame region). A matching finding stays in the report, reclassified
   * `intentional` with the declaration named and still marked for human review. Optional without a default.
   */
  qc: z
    .object({
      intentional: z
        .array(
          z
            .object({
              effect: z.string().min(3),
              reason: z.string().min(10),
              checks: z.array(z.enum(QC_DECLARABLE_CHECKS)).min(1),
              at: z.tuple([z.number().min(0), z.number().min(0)]).optional(),
              region: z
                .object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().gt(0).max(1), h: z.number().gt(0).max(1) })
                .strict()
                .optional(),
            })
            .strict(),
        )
        .min(1),
    })
    .strict()
    .optional(),
  /** Narrative metadata written by the story composer (role in the structure, staging intent, target tension). */
  story: z
    .object({
      role: z.string(),
      intent: z.string(),
      tension: z.number().min(0).max(1),
    })
    .optional(),
});
export type ShotSpec = z.infer<typeof ShotSpec>;

export const CastMember = z.object({
  id: z.string().min(1),
  character: z.string().min(1), // id in the character library
  role: z.string().min(1),
  /**
   * Optional: repo-relative path of a character spec (config/characters/…json) whose generated body replaces the
   * library character's MakeHuman macro body in the cinematic build (Cycles, and Three.js through the identity
   * asset). Stature must equal the character's height; refused in the protected productions.
   * docs/character-system/GENERATED_BODIES_IN_PRODUCTION.md.
   */
  body: z.string().min(1).optional(),
  /**
   * Optional (decision D7): repo-relative path of an appearance file (garments, shoes, hair, skin, eyes, colours from
   * the appearance catalogue) fitted to the generated body in `body`. Needs a look approval for this exact character
   * and appearance (D8, config/characters/look-approvals.json); refused in the protected productions.
   * docs/character-system/PRODUCTION_APPEARANCE.md.
   */
  appearance: z.string().min(1).optional(),
});

export const VoiceSpec = z.object({
  provider: z.string().min(1),
  voice: z.string().min(1),
  /** Speed multiplier applied by the provider when supported. */
  rate: z.number().positive().default(1),
  /** Post-processing chain id from the audio engine. */
  treatment: z.enum(['none', 'documentary', 'transmission']).default('documentary'),
  /** Optional pitch shift in semitones (rubberband, formant-safe range ±2). */
  pitch: z.number().min(-2).max(2).optional(),
});

export const Concept = z.object({
  title: z.string(),
  premise: z.string(),
  hook: z.string(),
  twist: z.string(),
  ending: z.string(),
  score: z.number().optional(),
});
export type Concept = z.infer<typeof Concept>;

export const ProductionSpec = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  archiveNumber: z.number().int().positive(),
  title: z.string().min(1),
  /**
   * The title the project id was made from, when the film has since been retitled and the id is kept on purpose
   * (ids name directories, output and history). Without it the validator warns that the id and title disagree.
   */
  workingTitle: z.string().min(1).optional(),
  topic: z.string().min(1),
  logline: z.string().min(10),
  format: z
    .object({
      width: z.number().int().default(1080),
      height: z.number().int().default(1920),
      fps: z.number().int().default(30),
      minDuration: z.number().default(30),
      maxDuration: z.number().default(45),
    })
    .prefault({}),
  concept: Concept,
  alternatives: z.array(Concept).default([]),
  setting: z.object({ location: z.string(), era: z.string(), description: z.string() }),
  cast: z.array(CastMember).default([]),
  voice: VoiceSpec,
  music: z.object({ cue: z.string().min(1), seed: z.number().int().default(1) }),
  seed: z.number().int().default(1),
  /** Narrative structure and story world used by the composer (absent for hand-written / legacy specs). */
  structure: z.string().optional(),
  world: z.string().optional(),
  /**
   * The foot contact model of legacy locomotion 1.0.0. Locomotion 2.0.0 ignores it (the plan holds every foot,
   * docs/FOOT_CONTACT.md; the validator says so in a note), and a production pinned to legacy keeps model 1 (2 or 3 is
   * an error). Kept so that a spec that sets it still parses. Optional and without a default on purpose: a spec without
   * it parses exactly as before (scriptHash and approvals unchanged).
   */
  animation: z
    .object({ contact: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional() })
    .strict()
    .optional(),
  /**
   * Delivery file options. Optional and without a default: a spec without it delivers exactly as before.
   *   color     delivery colour pipeline (src/lib/media/encoding.ts DELIVERY_COLORS): 'legacy' (BT.601 pixels under a
   *             BT.709 tag, every film before Part 3) or 'bt709@1.0.0' (pixels converted to the BT.709 matrix,
   *             src/core/delivery.ts). The validator refuses a colour pipeline in the protected productions.
   *   metadata  'fae-tags@1.0.0': the film carries `fae_*` MP4 tags (project, run, quality, spec and render
   *             configuration hashes, downgrades, …; docs/production/adr/ADR-042-quality-downgrades-metadata.md).
   *             They change the film's bytes, so they are opt-in and refused in the protected productions; every
   *             other film carries the same facts in its version's manifest only.
   *   outputs   further files composed with the film: 'master-prores@1.0.0' (an editing master, ProRes 422 HQ in MOV);
   *             'hevc@1.0.0' is refused by the validator until owner decision P6-O1. Refused in the protected
   *             productions.
   *   poster    `at`: the poster's frame time in seconds (default: 40 % of the film).
   */
  delivery: z
    .object({
      color: z.enum(DELIVERY_COLORS).optional(),
      metadata: z.enum(DELIVERY_METADATA).optional(),
      outputs: z.array(z.enum(DELIVERY_OUTPUTS)).optional(),
      poster: z
        .object({ at: z.number().min(0) })
        .strict()
        .optional(),
    })
    .strict()
    .optional(),
  /** Look components for every shot (see LookSelection). Opt-in; ARCHIVE productions may only use stable components. */
  look: LookSelection.optional(),
  /**
   * Which new-production defaults `fae new` applied (src/core/production-defaults.ts, decision D1): the profile and
   * each option's version. A record only: the values themselves are written into the spec. Refused in the protected
   * productions. Optional, no default.
   */
  defaults: z
    .object({
      profile: z.string().regex(/^[a-z0-9-]+@\d+\.\d+\.\d+$/),
      options: z.record(z.string(), z.string().regex(/^\d+\.\d+\.\d+$/)),
    })
    .strict()
    .optional(),
  shots: z.array(ShotSpec).min(1),
});
export type ProductionSpec = z.infer<typeof ProductionSpec>;
export type ProductionSpecInput = z.input<typeof ProductionSpec>;

export function parseProductionSpec(data: unknown): ProductionSpec {
  return ProductionSpec.parse(data);
}
