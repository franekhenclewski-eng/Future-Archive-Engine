/**
 * Defaults for NEW productions (internal Stage 1 decision D1; docs/engine-evaluation/PART4_DECISIONS.md A–F, G: the
 * bloom input clamp of decision D3, docs/engine-evaluation/STAGE1_DECISIONS.md, and H: the film's embedded `fae_*`
 * metadata, docs/production/adr/ADR-042-quality-downgrades-metadata.md). D1 and D3 decide open questions of
 * internal Stage 1 (global stage 1); the owner gave them in the brief of internal Stage 2 Part II, which is
 * global stage 3 work.
 *
 * The owner accepted the Part 4 recommendations as defaults for new productions. Each option is applied on its
 * own, has its own version and can be left out (`fae new … --defaults=A,F` or `--defaults=none`). They are applied
 * once, when `fae new` writes the spec: the values are written into project.json explicitly, so the spec stays the
 * single source of truth and a later change of this file never changes an existing production. The spec records
 * what was applied in `defaults` (profile and option versions).
 *
 * The protected productions (ARCHIVE 001–003) never receive them: `applyProductionDefaults` refuses them, and the
 * validator refuses a `defaults` record in them.
 */
import type { ProductionSpec } from './schema.js';
import { PROTECTED_PRODUCTIONS } from './delivery.js';
import { OCCLUSION_TABLES } from './look/occlusion.js';
import { resolveLook } from './look/index.js';

export const DEFAULTS_PROFILE = 'new-production@1.2.0';

export const DEFAULT_OPTION_IDS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const;
export type DefaultOptionId = (typeof DEFAULT_OPTION_IDS)[number];

/** Every published profile and its options: a spec written under an older profile stays valid. */
export const KNOWN_PROFILES: Record<string, readonly DefaultOptionId[]> = {
  'new-production@1.0.0': ['A', 'B', 'C', 'D', 'E', 'F'],
  // 1.1.0: G, the bloom input clamp (internal Stage 1 decision D3, accepted by the owner for new productions)
  'new-production@1.1.0': ['A', 'B', 'C', 'D', 'E', 'F', 'G'],
  // 1.2.0: H, the film's embedded metadata tags (Part VI quality modes and metadata, ADR-042)
  'new-production@1.2.0': DEFAULT_OPTION_IDS,
};

export interface DefaultChange {
  /** spec path, e.g. "delivery.color" or "shots[S03].look.ambientOcclusion" */
  field: string;
  value: unknown;
}

export interface DefaultOption {
  id: DefaultOptionId;
  version: string;
  /** versions published before this one: a spec that records one stays valid */
  previous?: readonly string[];
  title: string;
  /** what the option does to a new spec (written into the spec) or, for a rule-only option, what it checks */
  effect: string;
  /** the Part 4 evidence (decision report section) */
  source: string;
  /** apply to a spec in place; returns the changes made and, when nothing applies, why */
  apply(spec: ProductionSpec): { changes: DefaultChange[]; skipped?: string };
}

/** Environments whose occlusion was measured with the interior rig factor: the closed interiors of option D. */
export function closedInteriors(table = OCCLUSION_TABLES[OCCLUSION_TABLES.length - 1]!): string[] {
  return [...new Set(table.measurements.filter((m) => m.rigOcclusion < 0.5).map((m) => m.environment))].sort();
}

const hasRig = (spec: ProductionSpec, shot: ProductionSpec['shots'][number]) => {
  try {
    return !!resolveLook(spec.look, shot.look, shot.environment.template)?.lighting;
  } catch {
    return false;
  }
};

export const DEFAULT_OPTIONS: Record<DefaultOptionId, DefaultOption> = {
  A: {
    id: 'A',
    version: '1.0.0',
    title: 'BT.709 delivery conversion',
    effect: 'delivery.color = "bt709@1.0.0"',
    source: 'PART4_DECISIONS.md §A',
    apply(spec) {
      if (spec.delivery?.color) return { changes: [], skipped: `the spec already sets delivery.color "${spec.delivery.color}"` };
      spec.delivery = { ...spec.delivery, color: 'bt709@1.0.0' };
      return { changes: [{ field: 'delivery.color', value: 'bt709@1.0.0' }] };
    },
  },
  B: {
    id: 'B',
    // 1.0.0 wrote animation.contact = 3 (foot contact model 3), which every production but the pinned ones now ignores
    version: '2.0.0',
    previous: ['1.0.0'],
    title: 'Feet planted by locomotion 2.0.0',
    effect: 'no value is written: the locomotion plan holds the feet of every production that is not pinned to legacy (docs/FOOT_CONTACT.md), and QC checks them (foot-contact)',
    source: 'PART4_DECISIONS.md §B; ADR-050 (docs/production/adr/ADR-050-locomotion-plan.md)',
    apply() {
      return { changes: [], skipped: 'rule only: locomotion 2.0.0 plants the feet, animation.contact is not used' };
    },
  },
  C: {
    id: 'C',
    version: '1.0.0',
    title: 'Tablet grip named on every tablet action',
    effect: 'no value is written (a grip is creative); the validator warns on a held tablet or clipboard without a grip',
    source: 'PART4_DECISIONS.md §C',
    apply() {
      return { changes: [], skipped: 'rule only: the validator checks it' };
    },
  },
  D: {
    id: 'D',
    version: '1.0.0',
    title: 'Measured ambient occlusion in closed interiors',
    effect: `look.ambientOcclusion = "set@${OCCLUSION_TABLES[OCCLUSION_TABLES.length - 1]!.version}" on shots in a closed interior with a lighting rig`,
    source: 'PART4_DECISIONS.md §D',
    apply(spec) {
      const set = `set@${OCCLUSION_TABLES[OCCLUSION_TABLES.length - 1]!.version}`;
      const interiors = closedInteriors();
      const changes: DefaultChange[] = [];
      const noRig: string[] = [];
      for (const shot of spec.shots) {
        if (!interiors.includes(shot.environment.template) || shot.look?.ambientOcclusion !== undefined || spec.look?.ambientOcclusion !== undefined) continue;
        if (!hasRig(spec, shot)) {
          noRig.push(shot.id);
          continue;
        }
        shot.look = { ...shot.look, ambientOcclusion: set };
        changes.push({ field: `shots[${shot.id}].look.ambientOcclusion`, value: set });
      }
      const why = noRig.length ? `no lighting rig on ${noRig.join(', ')} (ambientOcclusion needs one)` : 'no shot in a closed interior';
      return changes.length ? { changes } : { changes, skipped: why };
    },
  },
  E: {
    id: 'E',
    version: '1.0.0',
    title: 'No global in-scattering',
    effect: 'no value is written: in-scattering stays per shot (look.inscatter, decision D4), checked against Cycles',
    source: 'PART4_DECISIONS.md §E',
    apply() {
      return { changes: [], skipped: 'rule only: in-scattering is a per-shot choice' };
    },
  },
  F: {
    id: 'F',
    version: '1.0.0',
    title: 'Physical falloff and unoccluded probe cap for dual-backend productions',
    effect: 'look.falloff = "physical@1.0.0" (and look.probeCap = "unoccluded" where a lighting rig exists) when a shot renders in Cycles',
    source: 'PART4_DECISIONS.md §F',
    apply(spec) {
      if (!spec.shots.some((s) => s.render?.backend === 'cycles')) return { changes: [], skipped: 'Three.js only: "authored" stays (the recommendation is for dual-backend productions)' };
      const changes: DefaultChange[] = [];
      if (spec.look?.falloff === undefined) {
        spec.look = { ...spec.look, falloff: 'physical@1.0.0' };
        changes.push({ field: 'look.falloff', value: 'physical@1.0.0' });
      }
      if (spec.look?.probeCap === undefined && spec.shots.every((s) => hasRig(spec, s))) {
        spec.look = { ...spec.look, probeCap: 'unoccluded' };
        changes.push({ field: 'look.probeCap', value: 'unoccluded' });
      }
      return changes.length ? { changes } : { changes, skipped: 'the spec already sets them' };
    },
  },
  G: {
    id: 'G',
    version: '1.0.0',
    title: 'Bloom input clamp',
    effect: 'look.bloomClamp = "glint-clamp@1.0.0" (Three.js: a pixel feeds at most luminance 128 into the bloom; a glint keeps a faint, steady halo instead of a large pulsing one)',
    source: 'STAGE1_DECISIONS.md §D3',
    apply(spec) {
      if (spec.look?.bloomClamp !== undefined) return { changes: [], skipped: `the spec already sets look.bloomClamp "${spec.look.bloomClamp}"` };
      spec.look = { ...spec.look, bloomClamp: 'glint-clamp@1.0.0' };
      return { changes: [{ field: 'look.bloomClamp', value: 'glint-clamp@1.0.0' }] };
    },
  },
  H: {
    id: 'H',
    version: '1.0.0',
    title: 'Embedded film metadata',
    effect: 'delivery.metadata = "fae-tags@1.0.0" (the film carries fae_* MP4 tags: project, run, quality, profile, spec and render-configuration hashes, engine, downgrades, audio, colour pipeline)',
    source: 'ADR-042 (docs/production/adr/ADR-042-quality-downgrades-metadata.md)',
    apply(spec) {
      if (spec.delivery?.metadata !== undefined) return { changes: [], skipped: `the spec already sets delivery.metadata "${spec.delivery.metadata}"` };
      spec.delivery = { ...spec.delivery, metadata: 'fae-tags@1.0.0' };
      return { changes: [{ field: 'delivery.metadata', value: 'fae-tags@1.0.0' }] };
    },
  },
};

export interface DefaultsRecord {
  profile: string;
  options: Partial<Record<DefaultOptionId, string>>;
}

export interface DefaultsReport {
  record: DefaultsRecord;
  applied: Array<{ option: DefaultOptionId; version: string; changes: DefaultChange[]; skipped?: string }>;
}

/** Parse `--defaults=`: "all" (default), "none", or a comma list of option ids. */
export function parseDefaultsSelection(arg: string | undefined): DefaultOptionId[] {
  if (arg === undefined || arg === 'all') return [...DEFAULT_OPTION_IDS];
  if (arg === 'none') return [];
  const ids = arg.split(',').map((s) => s.trim().toUpperCase());
  const bad = ids.filter((i) => !(DEFAULT_OPTION_IDS as readonly string[]).includes(i));
  if (bad.length) throw new Error(`--defaults: unknown option(s) ${bad.join(', ')} (options: ${DEFAULT_OPTION_IDS.join(', ')}, all, none)`);
  return [...new Set(ids)] as DefaultOptionId[];
}

/**
 * Apply the selected options to a new production's spec (in place) and record them in `spec.defaults`.
 * Refuses the protected productions.
 */
export function applyProductionDefaults(spec: ProductionSpec, selected: readonly DefaultOptionId[] = DEFAULT_OPTION_IDS): DefaultsReport {
  if ((PROTECTED_PRODUCTIONS as readonly string[]).includes(spec.id)) throw new Error(`${spec.id} is a protected production: new-production defaults never apply to it`);
  const applied: DefaultsReport['applied'] = [];
  const options: DefaultsRecord['options'] = {};
  for (const id of DEFAULT_OPTION_IDS) {
    if (!selected.includes(id)) continue;
    const o = DEFAULT_OPTIONS[id];
    const r = o.apply(spec);
    options[id] = o.version;
    applied.push({ option: id, version: o.version, changes: r.changes, ...(r.skipped ? { skipped: r.skipped } : {}) });
  }
  const record = { profile: DEFAULTS_PROFILE, options };
  if (selected.length) spec.defaults = record;
  return { record, applied };
}

/** Validator messages for a spec's `defaults` record (errors block; warnings inform). */
export function defaultsIssues(spec: ProductionSpec): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const d = spec.defaults;
  if (!d) return { errors, warnings };
  if ((PROTECTED_PRODUCTIONS as readonly string[]).includes(spec.id)) errors.push(`defaults: ${spec.id} is a protected production; new-production defaults never apply to it`);
  const profileOptions = KNOWN_PROFILES[d.profile];
  if (!profileOptions) errors.push(`defaults.profile "${d.profile}" is unknown (known: ${Object.keys(KNOWN_PROFILES).join(', ')})`);
  for (const [id, v] of Object.entries(d.options)) {
    const o = DEFAULT_OPTIONS[id as DefaultOptionId];
    if (!o) errors.push(`defaults.options.${id}: unknown option`);
    else if (profileOptions && !profileOptions.includes(o.id)) errors.push(`defaults.options.${id}: not part of profile ${d.profile}`);
    else if (o.version !== v && !o.previous?.includes(v)) errors.push(`defaults.options.${id}: version ${v} is unknown (known: ${[...(o.previous ?? []), o.version].join(', ')})`);
  }
  if (d.options.C)
    for (const shot of spec.shots)
      for (const c of shot.characters)
        if (['tablet', 'clipboard'].includes(c.holding) && !c.grip) warnings.push(`${shot.id} ${c.cast} holds a ${c.holding} without a grip: name "read" or "carry" (defaults option C)`);
  return { errors, warnings };
}
