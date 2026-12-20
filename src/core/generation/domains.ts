/**
 * Domain audit of FAE's generation (docs/UNIVERSAL_GENERATION_ARCHITECTURE.md): what each domain generates today,
 * classified A–D, where the code is, and which stage owns what is missing. Kept as data so that a test checks every
 * listed path exists and the documentation cannot claim more than the code has.
 *
 *   A  implemented and verified (tests and recorded evidence)
 *   B  partly implemented (some of the domain, or implemented without the shared record/fingerprint/gate)
 *   C  planned (a design or a contract exists, no generator)
 *   D  blocked (needs a decision, an approval, an asset or a stage that is not there)
 */
import type { Domain } from './artifact.js';

export type DomainClass = 'A' | 'B' | 'C' | 'D';

export interface DomainStatus {
  domain: Domain;
  class: DomainClass;
  /** what exists */
  has: string;
  /** what is missing, and who owns it */
  missing: string;
  /** code that implements what exists (checked by tests/universal-generation.test.ts) */
  code: string[];
  /** the global stage of docs/GLOBAL_ROADMAP.md that owns the next step: 3 (Character & Anatomy), 4 (Physics &
   * Animation), 5 (Assets & Environment), 6 (Audio & Cinematic Effects), 7 (Story & Content Generation) or 8
   * (Post-Production & Delivery). Until 2026-12-20 it held the older numbering of
   * docs/CROSS_STAGE_GENERATION_ROADMAP.md, one lower. */
  next: number;
  /** its results can be expressed as the shared artefact record (src/core/generation) today: body and appearance reports
   * carry one (`artifact`); grips through `gripArtifact` (the grasp CLI does not persist it) */
  sharedRecord: boolean;
}

export const DOMAIN_AUDIT: DomainStatus[] = [
  {
    domain: 'character-body',
    class: 'A',
    has: 'bodies generated from a spec (mh-skeletal 1.5.0), measured, judged by C1/C4/C10, reproducible by hash',
    missing: 'soft-tissue targets, more than one topology, posture (global stage 4)',
    code: ['src/engines/character/generation/blender/body_gen.py', 'src/engines/character/system/generation.ts', 'src/pipeline/body-generation.ts', 'src/engines/character/system/artifacts.ts'],
    next: 3,
    sharedRecord: true,
  },
  {
    domain: 'character-appearance',
    class: 'B',
    has: 'CC0 garments, hair and skin fitted to a generated body by the experimental appearance stage; layer clearance and penetration measured',
    missing: 'production use, cloth simulation (global stage 4), approved looks (owner)',
    code: ['src/engines/character/generation/blender/appearance_gen.py', 'src/engines/character/system/appearance.ts', 'src/engines/character/system/artifacts.ts'],
    next: 3,
    sharedRecord: true,
  },
  {
    domain: 'garment',
    class: 'B',
    has: 'legacy outfit blocks (Three.js), the sealed suit (Cycles), MakeHuman CC0 garments by mhclo fitting',
    missing: 'garments designed for FAE, tailoring parameters, cloth simulation (global stage 4)',
    code: ['src/engines/character/system/components.ts', 'src/engines/character/runtime/outfits.ts', 'src/engines/cycles/blender/costume.py'],
    next: 3,
    sharedRecord: false,
  },
  {
    domain: 'hair',
    class: 'B',
    has: 'MakeHuman CC0 hair meshes fitted to the generated head (alpha cards)',
    missing: 'strand hair, grooming, hair dynamics (global stage 4)',
    code: ['src/engines/character/generation/blender/appearance_gen.py'],
    next: 3,
    sharedRecord: false,
  },
  {
    domain: 'prop',
    class: 'B',
    has: 'prop library with grip sites; interaction objects with affordances, forbidden zones and controls',
    missing: 'generated prop geometry (the runtime draws six fixed props)',
    code: ['src/engines/character/system/props.ts', 'src/engines/character/system/interaction-objects.ts'],
    next: 5,
    sharedRecord: false,
  },
  {
    domain: 'grip',
    class: 'B',
    has: 'static grasp solved per hand and object, measured (contact, penetration, opposition, support, forbidden zones, controls), registry with invalidation',
    missing: 'drawing a solved grasp in the renderers (they draw the tablet contract only), reach and arm IK (global stage 4)',
    code: ['src/engines/character/system/grasp.ts', 'src/engines/character/system/artifacts.ts'],
    next: 4,
    sharedRecord: true,
  },
  {
    domain: 'material',
    class: 'A',
    has: 'PBR presets shared by both renderers, versioned',
    missing: 'character skin, hair and fabric presets tuned for the final look (owner review)',
    code: ['src/core/look/materials.ts'],
    next: 3,
    sharedRecord: false,
  },
  {
    domain: 'geometry',
    class: 'B',
    has: 'procedural set modules and floors',
    missing: 'a generator with measured output and gates',
    code: ['src/engines/render/library/catalog.ts', 'src/engines/render/library/floors.ts'],
    next: 5,
    sharedRecord: false,
  },
  {
    domain: 'environment',
    class: 'B',
    has: 'six authored environments in the Three.js runtime, exported to Cycles',
    missing: 'layout-as-data, generated environments, environment gates',
    code: ['src/engines/render/library/catalog.ts'],
    next: 5,
    sharedRecord: false,
  },
  {
    domain: 'location',
    class: 'C',
    has: 'story worlds name locations; the shot grammar uses them',
    missing: 'location generation and continuity between shots',
    code: ['src/engines/story/worlds.ts'],
    next: 5,
    sharedRecord: false,
  },
  {
    domain: 'lighting',
    class: 'A',
    has: 'unified lighting model, cinematic light rigs, falloff contract, both renderers',
    missing: 'lighting generated from a location',
    code: ['src/core/look/lighting.ts', 'src/core/look/falloff.ts'],
    next: 5,
    sharedRecord: false,
  },
  {
    domain: 'camera',
    class: 'A',
    has: 'camera and lens profiles, framing rules',
    missing: 'camera generated from blocking',
    code: ['src/core/look/camera.ts', 'src/core/framing.ts'],
    next: 7,
    sharedRecord: false,
  },
  {
    domain: 'animation',
    class: 'B',
    has: 'procedural locomotion, poses, foot contact model 3, the tablet grip contract',
    missing: 'motion for generated bodies, grasp approach and release, retargeting (global stage 4)',
    code: ['src/engines/character/locomotion.ts', 'src/engines/character/foot-contact.ts', 'src/engines/character/posture.ts'],
    next: 4,
    sharedRecord: false,
  },
  {
    domain: 'physics',
    class: 'C',
    has: 'masses on props and interaction objects (each with its source); grasp load limits (estimates)',
    missing: 'any simulation: rigid bodies, cloth, hair, contact dynamics (global stage 4)',
    code: ['src/engines/character/system/interaction-objects.ts'],
    next: 4,
    sharedRecord: false,
  },
  {
    domain: 'audio',
    class: 'A',
    has: 'procedural ambience, SFX, music and mix with loudness QC; neural and recorded narration paths',
    missing: 'sound generated from scene physics (global stage 6)',
    code: ['src/engines/audio/mixer.ts', 'src/engines/audio/sfx-v2.ts', 'src/engines/audio/music.ts'],
    next: 6,
    sharedRecord: false,
  },
  {
    domain: 'effect',
    class: 'B',
    has: 'atmosphere profiles (in-scattering) in both renderers',
    missing: 'particles, destruction, fluids (global stage 6)',
    code: ['src/core/look/atmosphere.ts'],
    next: 6,
    sharedRecord: false,
  },
  {
    domain: 'story',
    class: 'A',
    has: 'story engine: structures, worlds, composition, critique and validation',
    missing: 'story that drives generated characters and locations (global stage 7)',
    code: ['src/engines/story/engine.ts', 'src/engines/story/validate.ts'],
    next: 7,
    sharedRecord: false,
  },
  {
    domain: 'post',
    class: 'A',
    has: 'grade stage, composition, subtitles, delivery conversion, shot QC',
    missing: 'post-production driven by generated metadata (global stage 8)',
    code: ['src/engines/cycles/grade-stage.ts', 'src/engines/editing/compose.ts', 'src/pipeline/deliver.ts'],
    next: 8,
    sharedRecord: false,
  },
];
