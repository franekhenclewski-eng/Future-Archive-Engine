/**
 * Story / shot-list consistency validation. Runs before anything expensive.
 * Errors block production; warnings are reported for the human reviewer.
 *
 * It verifies that the spec is (1) structurally a good short (hook first,
 * beats escalate, length on target, varied shot sizes), (2) renderable
 * (every environment, anchor, prop, control, cast member, sound and music cue
 * exists) and (3) free of contradictory instructions (e.g. two overlapping
 * walks for one character, narration lines that cannot fit).
 */
import { KOKORO_VOICES, SFX, MUSIC_CUES } from '../audio/index.js';
import { loadSeriesConfig } from '../../core/config.js';
import type { CharacterAction, PointRef, ProductionSpec, ShotSpec } from '../../core/schema.js';
import { buildTimeline } from '../../core/timeline.js';
import { environments, props as propCatalog, resolveTarget, POST_CONTROLS, QUALITY, type QualityName } from '../render/index.js';
import { castAppearanceIssues, castBodyIssues, castCharacter, characters, cinematicFootSource } from '../character/index.js';
import { lensGrammar, pacing } from '../../core/style.js';
import { critiqueSpec } from './critique.js';
import { soundPictureIssues } from './sound-picture.js';
import { identityIssues } from './identity.js';
import { groundIssues } from './ground.js';
import { locomotionIssues } from './locomotion.js';
import { furnitureIssues } from './furniture.js';
import { lookIssues } from '../../core/look/index.js';
import { PROTECTED_PRODUCTIONS } from '../../core/delivery.js';
import { locomotionModeFor } from '../../core/locomotion-pin.js';
import { defaultsIssues } from '../../core/production-defaults.js';
import { frontalFaceIssues } from './faces.js';
import { DELIVERY_FPS, DELIVERY_LEVEL, frameMacroblocks } from '../../lib/media/encoding.js';

import { countWords, type Issue } from './text.js';
export { countWords, type Issue } from './text.js';

const BEAT_ORDER = ['hook', 'setup', 'development', 'escalation', 'climax', 'resolution'];
/** Local, free providers. Anything else is an external adapter that needs approval. */
const VOICE_PROVIDERS = ['kokoro', 'file', 'flite', 'silent'];

/**
 * A film format larger than the final tier renders (QUALITY.final): Three.js draws every tier at its fixed size and
 * compose scales the shots to the format, so the picture would be scaled up, even at final, where nothing said so.
 * A warning for a run below final (or when no quality is given: `fae validate`), an error for a final run
 * (docs/production/adr/ADR-042-quality-downgrades-metadata.md). Every such run records the `upscale` downgrade.
 */
export function formatUpscaleIssues(spec: Pick<ProductionSpec, 'format'>, quality?: QualityName): Issue[] {
  const { width, height } = spec.format;
  const top = QUALITY.final;
  if (!(width > top.width || height > top.height)) return [];
  const what = `format ${width}x${height} is larger than the final tier renders (${top.width}x${top.height}): compose scales the picture up (an upscale, recorded as a downgrade)`;
  return quality === 'final'
    ? [{ severity: 'error', message: `${what}; a final film is never upscaled: use a format of at most ${top.width}x${top.height}` }]
    : [{ severity: 'warning', message: `${what}; a final run refuses it` }];
}

/**
 * The delivery options of the spec (`delivery`): the opt-in tags and further outputs are refused in the protected
 * productions (they change or add film bytes, a decision reserved for the owner, as the colour pipeline), HEVC is
 * refused until owner decision P6-O1, and the poster's time must be inside the film.
 */
export function deliveryIssues(spec: Pick<ProductionSpec, 'id' | 'delivery'>, filmSeconds: number): Issue[] {
  const issues: Issue[] = [];
  const err = (message: string) => issues.push({ severity: 'error', message });
  const d = spec.delivery;
  if (!d) return issues;
  const protectedId = (PROTECTED_PRODUCTIONS as readonly string[]).includes(spec.id);
  // the protected productions keep the pipeline they were made with; changing it is the owner's decision
  if (d.color && protectedId) err(`delivery.color "${d.color}": the delivery colour pipeline of ${spec.id} is a decision reserved for the owner (protected production)`);
  if (d.metadata && protectedId) err(`delivery.metadata "${d.metadata}": embedded tags change the film's bytes; ${spec.id} is a protected production (its facts stay in the manifest)`);
  const outputs = d.outputs ?? [];
  if (outputs.length && protectedId) err(`delivery.outputs ${outputs.join(', ')}: further outputs of ${spec.id} are a decision reserved for the owner (protected production)`);
  const twice = outputs.filter((o, i) => outputs.indexOf(o) !== i);
  if (twice.length) err(`delivery.outputs names ${[...new Set(twice)].join(', ')} more than once`);
  if (outputs.includes('hevc@1.0.0')) err('delivery.outputs "hevc@1.0.0" is refused, pending owner decision P6-O1');
  if (d.poster && !(d.poster.at < filmSeconds)) err(`delivery.poster.at ${d.poster.at} s is not inside the film (${filmSeconds.toFixed(2)} s long)`);
  return issues;
}

/**
 * The cast members whose steps are planned on an estimated foot: the cinematic body they are drawn from was not measured
 * on its current build. The measured foot can take a walk that passes here out of the rules, so the report says it.
 */
function estimatedFeet(spec: ProductionSpec): string[] {
  if (locomotionModeFor(spec.id) !== 'plan') return [];
  return spec.cast.flatMap((m) => {
    const source = cinematicFootSource(castCharacter(spec, m.id)!);
    if (!source || source === 'measured' || !spec.shots.some((s) => s.characters.some((c) => c.cast === m.id))) return [];
    const estimate = source === 'estimated' ? 'measured on another build of the character than the one that is drawn' : 'never measured';
    const [foot, remedy] = m.body
      ? [`its generated body ${m.body}`, 'a run makes and measures the body, then checks the steps of this cast member again on its own foot']
      : [`"${m.character}"`, 'run `npm run fae -- characters measure` (needs Blender); until then no run draws its cinematic body'];
    return [`cast "${m.id}": the foot of ${foot} is only estimated here (${estimate}): ${remedy}`];
  });
}

export function validateSpec(spec: ProductionSpec, opts: { quality?: QualityName } = {}): Issue[] {
  const issues: Issue[] = [];
  const err = (message: string, shot?: string) => issues.push({ severity: 'error', shot, message });
  const warn = (message: string, shot?: string) => issues.push({ severity: 'warning', shot, message });
  const tl = buildTimeline(spec);

  // ---------------------------------------------------------------- structure
  const ids = spec.shots.map((s) => s.id);
  if (new Set(ids).size !== ids.length) err('shot ids are not unique');
  ids.forEach((id, i) => id !== `S${String(i + 1).padStart(2, '0')}` && warn(`shot id ${id} out of sequence (expected S${String(i + 1).padStart(2, '0')})`));
  if (tl.duration < spec.format.minDuration || tl.duration > spec.format.maxDuration) err(`film length ${tl.duration.toFixed(2)} s outside ${spec.format.minDuration}–${spec.format.maxDuration} s`);
  // every renderer draws a quality at its fixed size (QUALITY) and compose scales the shots to spec.format without
  // keeping their aspect, so a format of another aspect would come out stretched
  const { width, height, fps } = spec.format;
  if (!(width > 0 && height > 0)) err(`format ${width}x${height}: width and height must be positive`);
  else {
    const off = Object.entries(QUALITY).filter(([, q]) => width * q.height !== height * q.width);
    if (off.length) err(`format ${width}x${height} is not the aspect the renderers draw (${off.map(([n, q]) => `${n} ${q.width}x${q.height}`).join(', ')}): compose would stretch the picture`);
    // the delivery encode is 4:2:0 (DELIVERY_VIDEO_ARGS -pix_fmt yuv420p): libx264 refuses an odd side, and only at
    // compose, after every shot has rendered
    if (width % 2 || height % 2) err(`format ${width}x${height}: width and height must be even (the delivery encode is yuv420p, 4:2:0)`);
    // the delivery encode declares an H.264 level: libx264 encodes a larger frame with only a warning, into a stream that
    // breaks the level it is labelled with (inside the frame limit, every allowed fps is inside the rate limit)
    const mbs = frameMacroblocks(width, height);
    if (mbs > DELIVERY_LEVEL.maxFrameMacroblocks)
      err(`format ${width}x${height}: ${mbs} macroblocks a frame, more than the ${DELIVERY_LEVEL.maxFrameMacroblocks} of H.264 level ${DELIVERY_LEVEL.level}, which the delivery encode declares`);
    // a format larger than the final tier: scaled up by compose (a warning below final, an error at final)
    issues.push(...formatUpscaleIssues(spec, opts.quality));
  }
  if (!Number.isInteger(fps) || fps < DELIVERY_FPS.min || fps > DELIVERY_FPS.max) err(`format fps ${fps} is not a whole number from ${DELIVERY_FPS.min} to ${DELIVERY_FPS.max}`);
  if (spec.shots[0].beat !== 'hook') err('the first shot must be the hook');
  if (spec.shots[0].duration > pacing.hookMaxSeconds + 1) warn(`hook shot is ${spec.shots[0].duration}s — keep the hook under ~${pacing.hookMaxSeconds}s`, spec.shots[0].id);
  if (!spec.shots.some((s) => s.beat === 'climax')) err('no climax beat');
  let maxBeat = 0;
  for (const s of spec.shots) {
    const b = BEAT_ORDER.indexOf(s.beat);
    if (b < maxBeat) err(`beat "${s.beat}" after "${BEAT_ORDER[maxBeat]}" — story must escalate, not regress`, s.id);
    maxBeat = Math.max(maxBeat, b);
    if (s.duration < pacing.minShot || s.duration > pacing.maxShot) warn(`shot length ${s.duration}s outside ${pacing.minShot}–${pacing.maxShot}s`, s.id);
  }
  const sizes = new Set(spec.shots.map((s) => s.camera.size));
  if (sizes.size < pacing.minDistinctShotSizes) warn(`only ${sizes.size} distinct shot sizes — vary framing (≥${pacing.minDistinctShotSizes})`);
  for (let i = 1; i < spec.shots.length; i++) {
    const a = spec.shots[i - 1];
    const b = spec.shots[i];
    if (a.camera.size === b.camera.size && a.environment.template === b.environment.template && a.camera.rig.type === b.camera.rig.type)
      warn(`consecutive shots ${a.id}/${b.id} share size, place and move — risk of a jump cut`, b.id);
  }
  if (spec.shots[spec.shots.length - 1].transitionOut.type !== 'cut') warn('transition out of the last shot is ignored');

  // ---------------------------------------------------------------- cast & voice & music
  for (const m of spec.cast) if (!characters[m.character]) err(`cast "${m.id}" uses unknown character "${m.character}"`);
  // generated bodies (cast[].body): never in the protected productions, stature equal to the character's height
  castBodyIssues(spec, PROTECTED_PRODUCTIONS).forEach((m) => err(m));
  // clothing and hair (cast[].appearance, D7): only with a generated body, never in the protected productions, and
  // only with the owner's look approval (D8)
  castAppearanceIssues(spec, PROTECTED_PRODUCTIONS).forEach((m) => err(m));
  for (const m of spec.cast.filter((c) => c.body && characters[c.character]?.cinematic))
    warn(
      `cast "${m.id}" draws generated body ${m.body}: Cycles builds it; Three.js shows it only through the shared identity model (threejs.cinematicIdentities), otherwise the procedural character is drawn`,
    );
  if (!VOICE_PROVIDERS.includes(spec.voice.provider)) warn(`voice provider "${spec.voice.provider}" is an external adapter — requires approval and configuration`);
  if (spec.voice.provider === 'kokoro' && !KOKORO_VOICES[spec.voice.voice]) err(`unknown Kokoro voice "${spec.voice.voice}" (${Object.keys(KOKORO_VOICES).join(', ')})`);
  const narrator = loadSeriesConfig().narrator;
  if (spec.voice.provider === narrator.provider && spec.voice.voice !== narrator.voice)
    warn(`narrator voice "${spec.voice.voice}" differs from the series narrator "${narrator.voice}" (config/series.json) — episodes should sound like one series`);
  if (!loadSeriesConfig().narration.finalProviders.includes(spec.voice.provider) && VOICE_PROVIDERS.includes(spec.voice.provider))
    warn(`voice provider "${spec.voice.provider}" is draft-only: a final-quality production refuses it (config/series.json narration.finalProviders)`);
  if (spec.voice.provider === 'flite' || spec.voice.provider === 'silent')
    warn(`voice provider "${spec.voice.provider}" is a scratch/placeholder voice — the film will be blocked from production readiness`);
  if (!MUSIC_CUES[spec.music.cue]) err(`unknown music cue "${spec.music.cue}"`);
  const castIds = new Set(spec.cast.map((c) => c.id));

  // ---------------------------------------------------------------- per shot
  spec.shots.forEach((shot, i) => validateShot(shot, tl.shots[i].handle));

  function validateShot(shot: ShotSpec, handle: number) {
    const S = shot.id;
    const env = environments[shot.environment.template];
    if (!env) {
      err(`unknown environment "${shot.environment.template}"`, S);
      return;
    }
    if (!env.lightingPresets[shot.lighting.preset]) err(`lighting preset "${shot.lighting.preset}" not defined for ${env.id} (${Object.keys(env.lightingPresets).join(', ')})`, S);
    if (shot.lighting.intent === 'low-key' && shot.camera.size === 'insert')
      warn('lighting.intent "low-key" on an insert shot: documents, screens and plates must read — QC still checks the subject and clipping', S);
    const propIds = new Set<string>();
    for (const p of shot.props) {
      if (propIds.has(p.id)) err(`duplicate prop id "${p.id}"`, S);
      propIds.add(p.id);
      if (!propCatalog[p.asset]) err(`unknown prop asset "${p.asset}"`, S);
    }
    const shotCast = new Set(shot.characters.map((c) => c.cast));
    const checkRef = (ref: PointRef | undefined, what: string) => {
      if (ref === undefined || Array.isArray(ref)) return;
      if (ref.startsWith('@')) {
        // the targets the runtime registers (render/library/catalog.ts resolveTarget, the shared contract)
        try {
          resolveTarget(shot.environment.template, ref, { props: shot.props, cast: shot.characters });
        } catch (e) {
          err(`${what} targets "${ref}" which is not in this shot: ${(e as Error).message}`, S);
        }
      } else if (!env.anchors[ref] && !env.surfaces?.[ref]) err(`${what} uses unknown anchor "${ref}" (available: ${[...Object.keys(env.anchors), ...Object.keys(env.surfaces ?? {})].join(', ')})`, S);
    };
    shot.props.forEach((p, k) => {
      if (typeof p.at !== 'string' || !p.at.startsWith('@')) return checkRef(p.at, `prop ${p.id}`);
      // a prop is placed when it is built: after the set and the props before it, before the characters
      try {
        resolveTarget(shot.environment.template, p.at, { props: shot.props.slice(0, k), cast: [] });
      } catch {
        err(`prop ${p.id} is placed at "${p.at}", which is no target of the set or of a prop listed before it`, S);
      }
    });
    // An id that is also a target of the set takes that target over (or, for a prop without target points, looks as if it
    // did). Productions pinned to legacy locomotion keep the rules they were made with.
    if (locomotionModeFor(spec.id) === 'plan') {
      const inSet = (name: string) => {
        try {
          return !!resolveTarget(shot.environment.template, `@${name}`, { props: [], cast: [] });
        } catch {
          return false;
        }
      };
      for (const [what, id] of [...shot.props.map((p) => ['prop', p.id]), ...shot.characters.map((c) => ['character', c.cast])])
        if (inSet(id)) err(`${what} id "${id}" is also the target "@${id}" of the ${env.id} set: rename the ${what}`, S);
    }

    for (const c of shot.characters) {
      if (!castIds.has(c.cast)) err(`character "${c.cast}" is not in the cast`, S);
      checkRef(c.at, `character ${c.cast}`);
      const walks = c.actions.filter((a) => a.clip === 'walk');
      for (const a of c.actions) validateAction(c.cast, a, c);
      // a grip describes how a tablet / clipboard is held (character/interaction.ts)
      if (c.grip && !['tablet', 'clipboard'].includes(c.holding))
        err(`${c.cast}: grip "${c.grip}" but holds ${c.holding === 'none' ? 'nothing' : `a ${c.holding}`} (grip applies to a tablet or clipboard)`, S);
      const sorted = [...walks].sort((x, y) => x.start - y.start);
      for (let k = 1; k < sorted.length; k++) if (sorted[k - 1].end === undefined || sorted[k - 1].end! > sorted[k].start) err(`character ${c.cast} has overlapping walk actions`, S);
      const recoil = c.actions.find((a) => a.clip === 'recoil');
      if (recoil && walks.some((w) => (w.end ?? Infinity) > recoil.start && w.start < recoil.start + 0.5 && estimatedWalkEnd(w) > recoil.start))
        err(`character ${c.cast} recoils while still walking`, S);
    }
    if (shotCast.size !== shot.characters.length) err('a cast member is placed twice in one shot', S);

    function castDef(cast: string) {
      return characters[spec.cast.find((m) => m.id === cast)?.character ?? ''];
    }
    function coveredFace(cast: string) {
      const d = castDef(cast);
      return !!d && d.outfit.headgear === 'helmet-visor' && d.outfit.visor !== 'clear';
    }
    function estimatedWalkEnd(w: CharacterAction) {
      return w.end ?? w.start + 30;
    }
    function validateAction(cast: string, a: CharacterAction, placement: { holding: string }) {
      if (a.start > shot.duration + handle) warn(`${cast} action ${a.clip} starts after the shot ends`, S);
      if (a.end !== undefined && a.end <= a.start) err(`${cast} action ${a.clip} ends before it starts`, S);
      if (a.clip === 'walk' && !a.path?.length) err(`${cast} walk has no path`, S);
      if (a.gait && a.clip !== 'walk') err(`${cast} ${a.clip} has a "gait" (only a walk has one)`, S);
      if (a.pace && a.clip !== 'walk') err(`${cast} ${a.clip} has a "pace" (only a walk changes its speed)`, S);
      if (a.pace && a.clip === 'walk') {
        const last = (a.path?.length ?? 0) - 1;
        const beyond = a.pace.find((p) => p.from >= last);
        if (beyond) err(`${cast} walk at ${a.start}s: "pace" from ${beyond.from}: the path has the points 0 to ${last}, and no speed starts at the last one`, S);
        if (a.pace.some((p, i) => i > 0 && p.from <= a.pace![i - 1].from)) err(`${cast} walk at ${a.start}s: the path points of "pace" must increase`, S);
      }
      if (['look', 'operate', 'press', 'point', 'turn'].includes(a.clip) && !a.target) err(`${cast} ${a.clip} needs a target`, S);
      if (a.clip === 'write' && !['clipboard', 'tablet'].includes(placement.holding)) err(`${cast} writes but holds no clipboard/tablet`, S);
      if (a.clip === 'examine' && placement.holding === 'none') warn(`${cast} examines with empty hands (holding: none)`, S);
      if (a.expression && coveredFace(cast)) warn(`${cast} has an expression but their face is covered by ${castDef(cast)?.outfit.headgear} — it will not be visible`, S);
      a.path?.forEach((p) => checkRef(p, `${cast} walk path`));
      checkRef(a.target, `${cast} ${a.clip}`);
    }

    // camera
    const cam = shot.camera;
    const [lo, hi] = lensGrammar[cam.size] ?? [12, 200];
    if (cam.lens < lo || cam.lens > hi) warn(`${cam.lens}mm is outside the lens grammar for a ${cam.size} (${lo}–${hi}mm)`, S);
    const r = cam.rig;
    if (r.type === 'static') (checkRef(r.position, 'camera'), checkRef(r.target, 'camera target'));
    if (r.type === 'dolly' || r.type === 'crane') [r.from.position, r.from.target, r.to.position, r.to.target].forEach((p) => checkRef(p, 'camera'));
    if (r.type === 'orbit') checkRef(r.center, 'camera orbit');
    if ((r.type === 'track' || r.type === 'pov') && !shotCast.has(r.subject)) err(`camera subject "${r.subject}" is not in the shot`, S);
    if (r.type === 'pov') checkRef(r.lookAt, 'pov lookAt');

    // tracks
    for (const [key, track] of Object.entries(shot.tracks)) {
      const [scope, control, extra] = key.split('.');
      let valid = false;
      if (extra === undefined) {
        if (scope === 'post') valid = control in POST_CONTROLS;
        else if (scope === env.scope) valid = control in env.controls || control === 'countdown';
        else if (propIds.has(scope)) valid = control in (propCatalog[shot.props.find((p) => p.id === scope)!.asset]?.controls ?? {});
        else if (shotCast.has(scope)) valid = control === 'flashlight';
      }
      if (!valid) err(`track "${key}" does not address a known control`, S);
      for (const k of track) if (k[0] > shot.duration + handle + 1e-6) warn(`track "${key}" has a key at ${k[0]}s after the shot ends`, S);
    }

    // audio
    for (const a of shot.audio.ambience) if (!SFX[a]) err(`unknown ambience "${a}"`, S);
    for (const c of shot.audio.sfx) {
      if (!SFX[c.id]) err(`unknown sfx "${c.id}"`, S);
      if (c.at > shot.duration + handle) warn(`sfx ${c.id} at ${c.at}s is after the shot`, S);
    }
    if (shot.audio.musicCut !== undefined && shot.audio.musicCut > shot.duration) err('musicCut is after the shot end', S);
    for (const n of shot.narration) if (n.at > shot.duration) err(`narration starts after the shot ends`, S);
    if (shot.transitionOut.type !== 'cut' && shot.transitionOut.duration <= 0) err(`${shot.transitionOut.type} needs a duration`, S);
  }

  // ---------------------------------------------------------------- narration budget
  const lines = spec.shots.flatMap((s, i) => s.narration.map((n) => ({ shot: s.id, start: tl.shots[i].start + n.at, words: countWords(n.spoken ?? n.text) })));
  for (let i = 0; i < lines.length; i++) {
    const next = i + 1 < lines.length ? lines[i + 1].start : tl.duration;
    const est = lines[i].words / pacing.wordsPerSecond;
    if (lines[i].start + est > next + 0.3) warn(`narration (~${est.toFixed(1)}s at ${pacing.wordsPerSecond} w/s) may not fit before the next line`, lines[i].shot);
  }
  const words = lines.reduce((a, l) => a + l.words, 0);
  if (words / tl.duration > pacing.wordsPerSecond) err(`narration density ${(words / tl.duration).toFixed(2)} w/s exceeds ${pacing.wordsPerSecond}`);

  // ---------------------------------------------------------------- identity: id, archive number, title (identity.ts)
  issues.push(...identityIssues(spec, loadSeriesConfig()));
  issues.push(...groundIssues(spec));
  // locomotion 2.0.0: every shot that is otherwise renderable is planned as rendering plans it (notes are for reports)
  const blocked = new Set(issues.filter((i) => i.severity === 'error').map((i) => i.shot ?? '*'));
  if (!blocked.has('*')) {
    const plans = new Map(); // planned once, read by both
    issues.push(...locomotionIssues(spec, { skip: blocked, plans }).filter((i): i is Issue => i.severity !== 'note'));
    issues.push(...furnitureIssues(spec, { skip: blocked, plans })); // feet in what stands on the set's floor
    estimatedFeet(spec).forEach((m) => warn(m));
  }

  // ---------------------------------------------------------------- look library (src/core/look): references, ARCHIVE protection
  const looks = lookIssues(spec.id, spec.look, spec.shots);
  looks.errors.forEach((m) => err(m));
  looks.warnings.forEach((m) => warn(m));

  // ---------------------------------------------------------------- new-production defaults (core/production-defaults.ts, D1)
  const defs = defaultsIssues(spec);
  defs.errors.forEach((m) => err(m));
  defs.warnings.forEach((m) => warn(m));

  // ---------------------------------------------------------------- delivery options (colour pipeline, tags, outputs, poster)
  issues.push(...deliveryIssues(spec, tl.duration));

  // ---------------------------------------------------------------- frontal face close-ups (faces.ts)
  issues.push(...frontalFaceIssues(spec));

  // ---------------------------------------------------------------- sound ↔ picture (sound-picture.ts)
  issues.push(...soundPictureIssues(spec));

  // ---------------------------------------------------------------- story quality (critique.ts)
  issues.push(...critiqueSpec(spec).issues);
  return issues;
}
