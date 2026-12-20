/**
 * Exchange verdicts (internal Stage 2 Part III, global stage 3; docs/character-system/COMPATIBILITY_MATRIX.md).
 *
 * Pure: the measurements of the round-trip test (exchange_test.py, src/pipeline/exchange.ts) in, one status per
 * subject (format × Blender version, cross-version import, Three.js) and aspect out, with the evidence. The status
 * says what FAE can rely on for a skinned character:
 *
 *   VERIFIED                   carried and measured equal within the tolerance
 *   VERIFIED WITH LIMITATIONS  carried, with a measured loss or a setting the importer must restore
 *   ADAPTER REQUIRED           not carried by the file; FAE would have to rebuild it on import
 *   INCOMPATIBLE               the format cannot hold it
 *   NOT VERIFIED               not tested here
 */

export const EXCHANGE_STATUS = ['VERIFIED', 'VERIFIED WITH LIMITATIONS', 'ADAPTER REQUIRED', 'INCOMPATIBLE', 'NOT VERIFIED'] as const;
export type ExchangeStatus = (typeof EXCHANGE_STATUS)[number];

/** Measured equality: 10 µm in position (positions are rounded to 10 µm in the reference), 1e-4 in UV and weight. */
export const EXCHANGE_TOLERANCE = { positionMm: 0.01, crossPositionMm: 0.02, posedMm: 0.1, uv: 1e-4, weight: 1e-3, silhouetteIoU: 0.98, colour: 0.02 } as const;

type Stats = { p99: number; max: number } | null | undefined;

export interface FormatResult {
  format: string;
  ok: boolean;
  error?: string;
  vertices?: number;
  /** every mesh object in the imported scene: an extra one is content the export carried that the source did not show */
  meshObjects?: string[];
  bones?: number;
  shapeKeys?: number;
  actions?: number;
  materials?: number;
  textureLoaded?: boolean;
  restErrorMm?: Stats;
  static?: boolean;
  posedErrorMm?: Stats;
  posedErrorMmMatchedSettings?: Stats;
  importedPreserveVolume?: boolean;
  sourcePreserveVolume?: boolean;
  shapeKeyValueAtPose?: number;
  weightDiff?: Stats;
  uvError?: Stats;
  /** per render engine: silhouette and colour of the import against the source, same camera and frame */
  render?: Record<string, { silhouetteIoU?: number; coverage?: number; meanColourDiff?: number; seconds?: number; error?: string }>;
}

export interface BlenderExchange {
  blender: string;
  source: { vertices: number; bones: number; shapeKeys: number; verticesOver4Influences?: number; maxInfluences?: number };
  results: Record<string, FormatResult>;
}

export interface CrossExchange {
  exportedBy: string;
  importedBy: string;
  results: Record<string, FormatResult & { exportedBy: string }>;
}

export interface ThreeResult {
  glbFrom: string;
  three: string;
  skinned: boolean;
  bones: number;
  morphTargets: number;
  clips: number;
  texture: boolean;
  maxInfluences: number;
  restErrorMm: Stats;
  posedErrorMm: Stats;
  posedErrorMmLinear: Stats;
}

export interface ExchangeVerdict {
  subject: string;
  aspect: 'geometry' | 'uv' | 'rig' | 'skinning' | 'shape-keys' | 'animation' | 'material' | 'import' | 'render-cycles' | 'render-eevee';
  status: ExchangeStatus;
  evidence: string;
}

const mm = (s: Stats) => (s ? `p99 ${s.p99} / max ${s.max} mm` : 'n/a');

/** Verdicts for one format in one Blender version, against the source it was made from. */
export function formatVerdicts(subject: string, r: FormatResult, src: BlenderExchange['source']): ExchangeVerdict[] {
  const T = EXCHANGE_TOLERANCE;
  if (!r.ok) return [{ subject, aspect: 'import', status: 'NOT VERIFIED', evidence: `round trip failed: ${r.error ?? 'unknown'}` }];
  const v: ExchangeVerdict[] = [];
  const add = (aspect: ExchangeVerdict['aspect'], status: ExchangeStatus, evidence: string) => v.push({ subject, aspect, status, evidence });

  const restOk = !!r.restErrorMm && r.restErrorMm.max <= T.positionMm;
  const split = (r.vertices ?? 0) > src.vertices ? `; ${r.vertices} vertices (split at UV seams, every source vertex present)` : '';
  add('geometry', restOk ? 'VERIFIED' : 'VERIFIED WITH LIMITATIONS', `rest position error ${mm(r.restErrorMm)}${split}`);

  if (r.uvError == null) add('uv', 'INCOMPATIBLE', 'no UV layer imported');
  else add('uv', r.uvError.max <= T.uv ? 'VERIFIED' : 'VERIFIED WITH LIMITATIONS', `UV error max ${r.uvError.max}`);

  const baked = !r.static && !r.bones && (r.posedErrorMm?.max ?? Infinity) <= T.posedMm;
  if (!r.bones) add('rig', 'INCOMPATIBLE', baked ? 'no armature: the deformation is baked per frame' : 'no armature or weights in the format');
  else if (r.bones !== src.bones) add('rig', 'VERIFIED WITH LIMITATIONS', `${r.bones} of ${src.bones} bones`);
  else if (r.weightDiff && r.weightDiff.max > T.weight)
    add(
      'rig',
      'VERIFIED WITH LIMITATIONS',
      `${r.bones} bones; weights differ by up to ${r.weightDiff.max} (p99 ${r.weightDiff.p99})${src.maxInfluences && src.maxInfluences > 4 ? `: ${src.verticesOver4Influences} vertices have more than 4 influences (up to ${src.maxInfluences})` : ''}`,
    );
  else add('rig', 'VERIFIED', `${r.bones} bones; weights equal (max difference ${r.weightDiff?.max ?? 0})`);

  if (r.static) add('skinning', 'INCOMPATIBLE', 'static mesh: nothing deforms');
  else if (baked) add('skinning', 'VERIFIED WITH LIMITATIONS', `baked vertex cache equal to the source pose (${mm(r.posedErrorMm)}); no rig to re-pose`);
  else {
    const matched = r.posedErrorMmMatchedSettings;
    const lost = r.importedPreserveVolume === false && r.sourcePreserveVolume !== false ? 'preserve volume (dual-quaternion skinning) is not carried; ' : '';
    if (matched && matched.max <= T.posedMm) add('skinning', lost ? 'VERIFIED WITH LIMITATIONS' : 'VERIFIED', `${lost}as imported ${mm(r.posedErrorMm)}; with the setting restored ${mm(matched)}`);
    else add('skinning', 'VERIFIED WITH LIMITATIONS', `${lost}as imported ${mm(r.posedErrorMm)}; with the setting restored ${mm(matched)}`);
  }

  if (!r.shapeKeys) add('shape-keys', 'INCOMPATIBLE', baked ? 'no shape keys: their effect is baked into the cache' : 'no shape keys in the format');
  else if (r.shapeKeyValueAtPose !== undefined && Math.abs(r.shapeKeyValueAtPose - 1) > 1e-3)
    add('shape-keys', 'VERIFIED WITH LIMITATIONS', `${r.shapeKeys} shape key imported; its animation is not bound (value ${r.shapeKeyValueAtPose} at the posed frame, source 1)`);
  else add('shape-keys', 'VERIFIED', `${r.shapeKeys} shape key, animated value carried`);

  if (r.static) add('animation', 'INCOMPATIBLE', 'no animation in the format');
  else if (baked) add('animation', 'VERIFIED WITH LIMITATIONS', 'baked per frame: plays back exactly, cannot be edited or retargeted');
  else add('animation', (r.actions ?? 0) > 0 ? 'VERIFIED' : 'ADAPTER REQUIRED', `${r.actions ?? 0} action(s) imported; pose compared at the source frame`);

  if (!r.materials) add('material', 'ADAPTER REQUIRED', 'no material imported (face sets only): FAE must reassign materials');
  else
    add(
      'material',
      r.textureLoaded ? 'VERIFIED' : 'VERIFIED WITH LIMITATIONS',
      `${r.materials} material(s); base-colour texture ${r.textureLoaded ? 'loaded' : 'missing'} (other channels not compared)`,
    );

  for (const [eng, x] of Object.entries(r.render ?? {})) {
    const aspect = eng === 'CYCLES' ? 'render-cycles' : 'render-eevee';
    if (x.error || x.silhouetteIoU === undefined) add(aspect, 'NOT VERIFIED', `render failed: ${x.error ?? 'no image'}`);
    else if (r.static) add(aspect, 'VERIFIED WITH LIMITATIONS', `renders the rest pose only (silhouette IoU ${x.silhouetteIoU} against the posed source)`);
    else if (x.silhouetteIoU < T.silhouetteIoU)
      add(
        aspect,
        'VERIFIED WITH LIMITATIONS',
        `silhouette IoU ${x.silhouetteIoU} against the source${(r.meshObjects?.length ?? 1) > 1 ? `; the import holds ${r.meshObjects!.length} mesh objects (${r.meshObjects!.join(', ')})` : ''}`,
      );
    else if ((x.meanColourDiff ?? 1) > T.colour) add(aspect, 'ADAPTER REQUIRED', `same silhouette (IoU ${x.silhouetteIoU}); colour differs by ${x.meanColourDiff}: the material did not come through`);
    else add(aspect, 'VERIFIED', `silhouette IoU ${x.silhouetteIoU}, colour difference ${x.meanColourDiff}, ${x.seconds} s`);
  }
  return v;
}

/** Cross-version import: a file one Blender version wrote, read by another. */
export function crossVerdicts(c: CrossExchange, sameVersion?: Record<string, FormatResult>): ExchangeVerdict[] {
  const T = EXCHANGE_TOLERANCE;
  const out: ExchangeVerdict[] = [];
  const newer = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }) > 0;
  for (const [fmt, r] of Object.entries(c.results)) {
    const subject = `${fmt} ${c.exportedBy} → ${c.importedBy}`;
    if (!r.ok) {
      out.push({ subject, aspect: 'import', status: 'INCOMPATIBLE', evidence: r.error ?? 'failed' });
      continue;
    }
    const rest = r.restErrorMm?.max ?? Infinity;
    const posed = r.posedErrorMmMatchedSettings?.max;
    // a format's own loss (glTF's 4 influences) is not a version problem: compare with the same-version round trip
    const own = sameVersion?.[fmt]?.posedErrorMmMatchedSettings?.max;
    const posedOk = r.static || posed === undefined || posed <= T.posedMm || (own !== undefined && Math.abs(posed - own) <= T.crossPositionMm);
    const fwd = fmt === 'blend' && newer(c.exportedBy, c.importedBy);
    const status: ExchangeStatus = rest <= T.crossPositionMm && posedOk ? (fwd ? 'VERIFIED WITH LIMITATIONS' : 'VERIFIED') : 'VERIFIED WITH LIMITATIONS';
    out.push({
      subject,
      aspect: 'import',
      status,
      evidence: `rest ${mm(r.restErrorMm)}${r.static ? '' : `, posed ${mm(r.posedErrorMmMatchedSettings)}`}${fwd ? '; opened by an older Blender: it warns of possible data loss, the test content survived' : ''}`,
    });
  }
  return out;
}

/** The GLB in Three.js (the runtime's loader), against Blender's pose. */
export function threeVerdicts(t: ThreeResult, src: BlenderExchange['source']): ExchangeVerdict[] {
  const subject = `Three.js ${t.three} (GLB from Blender ${t.glbFrom})`;
  const T = EXCHANGE_TOLERANCE;
  return [
    { subject, aspect: 'geometry', status: t.restErrorMm && t.restErrorMm.max <= T.positionMm ? 'VERIFIED' : 'VERIFIED WITH LIMITATIONS', evidence: `rest ${mm(t.restErrorMm)}` },
    {
      subject,
      aspect: 'rig',
      status: t.skinned && t.bones === src.bones ? 'VERIFIED WITH LIMITATIONS' : 'ADAPTER REQUIRED',
      evidence: `${t.bones} bones; at most ${t.maxInfluences} influences per vertex (source up to ${src.maxInfluences ?? '?'})`,
    },
    {
      subject,
      aspect: 'skinning',
      status: 'VERIFIED WITH LIMITATIONS',
      evidence: `linear skinning, 4 influences: against Blender's dual-quaternion pose ${mm(t.posedErrorMm)}; against Blender's linear pose ${mm(t.posedErrorMmLinear)}`,
    },
    { subject, aspect: 'shape-keys', status: t.morphTargets >= src.shapeKeys ? 'VERIFIED' : 'ADAPTER REQUIRED', evidence: `${t.morphTargets} morph target(s), animated by the clip` },
    { subject, aspect: 'animation', status: t.clips > 0 ? 'VERIFIED' : 'ADAPTER REQUIRED', evidence: `${t.clips} clip(s) played with AnimationMixer` },
    { subject, aspect: 'material', status: t.texture ? 'VERIFIED' : 'VERIFIED WITH LIMITATIONS', evidence: `base-colour map ${t.texture ? 'loaded' : 'missing'}` },
  ];
}

export function exchangeVerdicts(blender: Record<string, BlenderExchange>, cross: Record<string, CrossExchange>, three?: ThreeResult): ExchangeVerdict[] {
  const out: ExchangeVerdict[] = [];
  for (const [v, b] of Object.entries(blender)) for (const [fmt, r] of Object.entries(b.results)) out.push(...formatVerdicts(`${fmt} (Blender ${v})`, r, b.source));
  for (const c of Object.values(cross)) out.push(...crossVerdicts(c, blender[c.importedBy]?.results));
  const src = Object.values(blender)[0]?.source;
  if (three && src) out.push(...threeVerdicts(three, src));
  return out;
}
