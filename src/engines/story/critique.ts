/**
 * Story critique — the "does this make a good film" half of validation (validate.ts covers "can this render").
 *
 * Rule-based and deterministic. It reads narration, beats, the composer's story metadata (shot.story), and what
 * each shot actually shows (characters, props, animated controls, camera). It reports:
 *   causality   — revelations need evidence before them, consequences need a cause
 *   tension     — the curve rises to the climax and resolves after it
 *   lines       — caption length and word counts
 *   match       — narration claims that the picture contradicts or does not support
 *   repetition  — duplicated lines, over-used words, monotonous sentence openings
 *   ending      — a resolution that pays off something set up earlier
 *   contribution — shots that add nothing (no narration, no motion, no action)
 *   credibility — dates and on-screen text that disagree
 *
 * Errors are reserved for defects a viewer would notice as mistakes; everything else is a warning.
 */
import type { ProductionSpec, ShotSpec } from '../../core/schema.js';
import { countWords, type Issue } from './text.js';

const STOP = new Set(
  "a an the of and or to in on at for from with by is was were be been it its it's that this which who as into not yet has have had they them their there then than but so no one all any every each what when where why how just only still also too very same after before over under again out off up down here been being itself something nothing anything everything".split(
    ' ',
  ),
);

/** Fallback tension when a spec has no composer metadata (hand-written specs): derived from the beat. */
const BEAT_TENSION: Record<string, number> = { hook: 0.5, setup: 0.25, development: 0.45, escalation: 0.7, climax: 1, resolution: 0.3 };

export interface Critique {
  issues: Issue[];
  /** 0–100: a rough quality score used to rank drafts (100 − 10 per error − 3 per warning, floored at 0). */
  score: number;
  tension: number[];
}

const words = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9'\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOP.has(w));

function varies(track: Array<[number, number] | [number, number, string]>) {
  return track.some((k) => k[1] !== track[0][1]);
}

/** What the picture of a shot supports, for narration matching. */
function shows(shot: ShotSpec) {
  const keys = Object.keys(shot.tracks);
  const intent = shot.story?.intent ?? '';
  const display =
    ['instrument', 'evidence', 'operate'].includes(intent) ||
    shot.camera.size === 'insert' ||
    keys.some((k) => /\.(screens|signal|wall|countdown|activity)$/.test(k) && shot.tracks[k].some((x) => x[1] > 0.2));
  const darkening = keys.some((k) => /\.(power|work)$/.test(k) && shot.tracks[k].some((x) => x[1] === 0)) || 'post.fade' in shot.tracks || /blackout|dormant|dark|aftermath/.test(shot.lighting.preset);
  const light = keys.some((k) => /(flash|anomaly|specimen|aurora|intensity|emergency|alarm|lightning)$/.test(k)) || /anomaly|sighting|breach|alert/.test(shot.lighting.preset);
  const document = shot.props.some((p) => p.asset === 'teleprinter-note') || shot.overlays.some((o) => o.kind === 'file-stamp');
  return { people: shot.characters.length > 0, display, darkening, light, document };
}

export function critiqueSpec(spec: ProductionSpec): Critique {
  const issues: Issue[] = [];
  const err = (message: string, shot?: string) => issues.push({ severity: 'error', shot, message: `story: ${message}` });
  const warn = (message: string, shot?: string) => issues.push({ severity: 'warning', shot, message: `story: ${message}` });
  const shots = spec.shots;
  const roles = shots.map((s) => s.story?.role ?? s.beat);
  const tension = shots.map((s) => s.story?.tension ?? BEAT_TENSION[s.beat] ?? 0.5);

  // ---------------------------------------------------------------- causality
  const firstIdx = (pred: (r: string) => boolean) => roles.findIndex(pred);
  const climax = firstIdx((r) => r === 'climax');
  const evidence = firstIdx((r) => ['investigation', 'evidence', 'development', 'inciting'].includes(r));
  const reveal = firstIdx((r) => ['revelation', 'twist'].includes(r));
  if (reveal >= 0 && (evidence < 0 || evidence > reveal)) err('a revelation/twist comes before any investigation or evidence — the viewer has nothing to be surprised against', shots[reveal].id);
  if (climax >= 0 && !roles.slice(0, climax).some((r) => ['escalation', 'revelation', 'twist'].includes(r)))
    warn('the climax is not prepared by any escalation, revelation or twist', shots[climax].id);
  if (climax >= 0 && climax === shots.length - 1) warn('the film ends on the climax — no resolution beat to let it land');
  roles.forEach((r, i) => {
    if (r === 'aftermath' && climax >= 0 && i < climax && i !== 0) err('aftermath before the climax (only a cold open may show the aftermath first)', shots[i].id);
  });

  // ---------------------------------------------------------------- tension curve
  if (climax >= 0) {
    const peak = Math.max(...tension);
    if (tension[climax] < peak - 1e-6) warn(`the climax (tension ${tension[climax]}) is not the most tense shot (${peak})`, shots[climax].id);
    const pre = tension.slice(1, climax + 1); // the hook may start high (cold open)
    let drops = 0;
    for (let i = 1; i < pre.length; i++) if (pre[i] < pre[i - 1] - 0.2) drops++;
    if (drops > 1) warn(`tension drops ${drops} times before the climax — the build-up stalls`);
    if (pre.length >= 3) {
      const n = pre.length;
      const mx = (n - 1) / 2;
      const my = pre.reduce((a, b) => a + b, 0) / n;
      const slope = pre.reduce((a, y, x) => a + (x - mx) * (y - my), 0) / pre.reduce((a, _, x) => a + (x - mx) ** 2, 0);
      if (slope <= 0) warn('tension does not rise toward the climax');
    }
    const after = tension.slice(climax + 1);
    if (after.length && Math.max(...after) > tension[climax] - 0.3) warn('the shots after the climax stay as tense as the climax — no release');
  }
  if (tension[0] < 0.3) warn(`the hook is low-tension (${tension[0]}): the first 3 s must raise a question`, shots[0].id);

  // ---------------------------------------------------------------- lines
  const lines = shots.flatMap((s) => s.narration.map((n) => ({ shot: s, text: n.text, spoken: n.spoken ?? n.text, at: n.at })));
  for (const l of lines) {
    const w = countWords(l.spoken);
    if (w > 12) warn(`line has ${w} words — split it (≤12 per caption)`, l.shot.id);
    if (l.text.length > 64) warn(`caption is ${l.text.length} characters — two lines on a phone at most (~64)`, l.shot.id);
  }
  if (lines.length && lines[0].shot !== shots[0]) warn('the hook shot has no narration');
  if (lines.length && lines[0].at > 0.6) warn(`the first line starts at ${lines[0].at}s — start speaking within the first half second`, shots[0].id);

  // ---------------------------------------------------------------- repetition
  const seen = new Map<string, string>();
  for (const l of lines) {
    const k = l.text
      .toLowerCase()
      .replace(/[^a-z0-9 ]/g, '')
      .trim();
    if (seen.has(k)) err(`line repeats ${seen.get(k)}: "${l.text}"`, l.shot.id);
    else seen.set(k, l.shot.id);
  }
  const counts = new Map<string, number>();
  for (const l of lines) for (const w of new Set(words(l.text))) counts.set(w, (counts.get(w) ?? 0) + 1);
  for (const [w, c] of counts) if (c >= 3) warn(`"${w}" is used in ${c} lines — vary the wording`);
  const openers = lines.map((l) =>
    l.text
      .split(/\s+/)[0]
      .toLowerCase()
      .replace(/[^a-z]/g, ''),
  );
  for (let i = 2; i < openers.length; i++) if (openers[i] && openers[i] === openers[i - 1] && openers[i] === openers[i - 2]) warn(`three lines in a row start with "${openers[i]}"`, lines[i].shot.id);

  // ---------------------------------------------------------------- narration ↔ picture
  for (const l of lines) {
    const t = l.text.toLowerCase();
    const s = shows(l.shot);
    if (
      (/\b(empty|abandoned|no one was|nobody was)\b/.test(t) || /\b(they|team|crew|everyone|operators|engineers) (were|was) (gone|missing)\b/.test(t)) &&
      !/\belse\b/.test(t) &&
      s.people &&
      l.shot.beat !== 'setup'
    )
      warn(`narration says the place is empty/gone, but the shot shows people`, l.shot.id);
    if (/\b(signal|reading|readings|screen|display|numbers|recording|recordings|instruments?|logs?|data|measurement)\b/.test(t) && !s.display && !s.light && !s.people)
      warn(`narration talks about instruments/data, but the shot shows neither a display nor anyone working`, l.shot.id);
    if (/\b(lights went out|went dark|blackout|power failed)\b/.test(t) && !s.darkening) warn('narration says the lights go out, but nothing darkens in the shot', l.shot.id);
    if (/\b(glow|glowing|brighter|flash|light came on|blinding)\b/.test(t) && !s.light) warn('narration describes light/glow the picture does not show', l.shot.id);
    if (/\b(printed|page|note|sheet|annotation|message|entry)\b/.test(t) && l.shot.beat === 'resolution' && !s.document) warn('narration refers to a document the shot does not show', l.shot.id);
  }

  // ---------------------------------------------------------------- every shot contributes
  for (const s of shots) {
    const moving = s.camera.rig.type !== 'static' || s.camera.handheld > 0.3;
    const animated = Object.values(s.tracks).some(varies);
    const acting = s.characters.some((c) => c.actions.length > 0);
    if (!s.narration.length && !acting && !animated && s.duration > 2.5) warn('shot has no narration, no action and no change — it adds nothing', s.id);
    else if (!moving && !acting && !animated) warn('visually inert: static camera, nobody acts, nothing changes', s.id);
  }

  // ---------------------------------------------------------------- ending
  const last = shots[shots.length - 1];
  if (last.beat !== 'resolution') err('the last shot is not a resolution beat', last.id);
  if (!last.overlays.some((o) => o.kind === 'end-card')) warn('no end card on the last shot', last.id);
  const finalLine = last.narration[last.narration.length - 1]?.text ?? '';
  if (finalLine.trim().endsWith('?')) warn('the film ends on a question — end on a statement and let the image ask', last.id);
  const setupWords = new Set([
    ...shots.slice(0, Math.max(1, climax)).flatMap((s) => s.narration.flatMap((n) => words(n.text))),
    ...words(`${spec.concept.premise} ${spec.concept.hook} ${spec.concept.twist}`),
  ]);
  const ending = [...shots.slice(climax + 1).flatMap((s) => s.narration.flatMap((n) => words(n.text))), ...last.props.flatMap((p) => words(String(p.params.text ?? '')))];
  if (climax >= 0 && !ending.some((w) => setupWords.has(w)) && !/sign|name|three/.test(finalLine.toLowerCase())) warn('the ending does not call back to anything set up earlier — no payoff');

  // ---------------------------------------------------------------- credibility
  const eraYear = Number(spec.setting.era.match(/\b(1[89]\d\d|20\d\d)\b/)?.[1] ?? 0);
  const narratedYears = lines.flatMap((l) => [...l.text.matchAll(/\b(1[89]\d\d|20\d\d)\b/g)].map((m) => Number(m[1])));
  if (eraYear && narratedYears.length && !narratedYears.includes(eraYear) && narratedYears.every((y) => y < eraYear))
    warn(`narration years ${narratedYears.join(', ')} never match the setting year ${eraYear}`);
  for (const s of shots)
    for (const o of s.overlays) if (o.kind === 'timestamp' && eraYear && !o.text.includes(String(eraYear))) err(`timestamp "${o.text}" disagrees with the setting year ${eraYear}`, s.id);

  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.length - errors;
  return { issues, score: Math.max(0, 100 - errors * 10 - warnings * 3), tension };
}
