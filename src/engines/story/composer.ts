/**
 * Shot composer — structure × world → a renderable ProductionSpec.
 *
 * For each slot of a narrative structure the composer:
 * - resolves the location (exterior / main / second interior of the world);
 * - picks a lighting preset from the slot's tension;
 * - stages the slot's intent with the stage table of that set (worlds.ts): camera rig and size, characters and
 *   their actions, props, animated controls, sound effects;
 * - fills the narration line.
 *
 * Everything is deterministic for a seed. The output is a draft: it validates and renders, and a human (or the
 * story-architect skill) refines it before script approval.
 */
import type { z } from 'zod';
import {
  parseProductionSpec,
  type CameraRig,
  type Concept,
  type Overlay,
  type PointRef,
  type ProductionSpec,
  type ShotSpec as ShotSpecSchema,
  type Track,
  type Vec3,
  type CharacterPlacement as CharacterPlacementZ,
  type PropPlacement as PropPlacementZ,
  type SfxCue as SfxCueZ,
  type ShotSpec as ShotSpecZ,
} from '../../core/schema.js';
import { prng } from '../../core/math.js';
import { environments, floorAt, objectAt } from '../render/index.js';
import { lensGrammar, pacing } from '../../core/style.js';
import { CONSOLE_INTENTS, ROLE_BEAT, type Intent, type Slot, type Structure } from './structures.js';
import { STAGES, STATION_NAMES, type Cam, type Stage, type World } from './worlds.js';
import { countWords } from './text.js';
import { characters as characterLibrary } from '../character/index.js';
import { loadSeriesConfig } from '../../core/config.js';
import { inFrame, projectPoint } from '../../core/framing.js';

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const ONES = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
/** Preset names that are dark enough to need hand-held flashlights in interiors. */
const DARK_PRESETS = new Set(['dormant', 'flashlights', 'dark', 'blackout', 'failing', 'aftermath', 'sealed', 'closed']);

export const numberWords = (n: number): string => (n < 20 ? ONES[n] : n < 100 ? TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : '') : String(n));

export function yearWords(y: number): string {
  const hi = Math.floor(y / 100);
  const lo = y % 100;
  if (y >= 2000 && y < 2010) return `two thousand${lo ? ' ' + ONES[lo] : ''}`;
  return `${numberWords(hi)} ${lo === 0 ? 'hundred' : lo < 10 ? 'oh ' + ONES[lo] : numberWords(lo)}`;
}

/** Caption text → text a TTS engine reads naturally (years, clock times, small numbers). */
export function speakable(text: string): string {
  return text
    .replace(/\b([01]?\d):([0-5]\d)\b/g, (_, h: string, m: string) => {
      const hh = numberWords(Number(h) || 12);
      const mm = Number(m);
      return mm === 0 ? `${hh} o'clock` : `${hh} ${mm < 10 ? 'oh ' + ONES[mm] : numberWords(mm)}`;
    })
    .replace(/\b(1[89]\d\d|20\d\d)\b/g, (_, y: string) => yearWords(Number(y)))
    .replace(/\b(\d{1,2})\b/g, (_, n: string) => numberWords(Number(n)));
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function fillTemplate(t: string, vars: Record<string, string>): string {
  return t.replace(/\{([a-zA-Z]+)\}/g, (m, k: string) => {
    if (vars[k] !== undefined) return vars[k];
    const lower = k.charAt(0).toLowerCase() + k.slice(1);
    if (vars[lower] !== undefined) return cap(vars[lower]);
    throw new Error(`unknown template slot ${m} in "${t}"`);
  });
}

// ------------------------------------------------------------------ geometry helpers

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: Vec3): Vec3 => mul(a, 1 / (len(a) || 1));
const r3 = (a: Vec3): Vec3 => [round(a[0]), round(a[1]), round(a[2])];
const round = (x: number) => Math.round(x * 100) / 100;

function resolve(st: Stage, ref: PointRef): Vec3 {
  if (Array.isArray(ref)) return ref;
  const env = environments[st.env];
  const a = env.anchors[ref] ?? env.surfaces?.[ref]?.point;
  if (!a) throw new Error(`stage ${st.env}: unknown anchor ${ref}`);
  return a;
}
/** Move a camera toward (+) or away from (−) its target by `m` metres. */
function push(st: Stage, cam: Cam, m: number): Cam {
  const dir = norm(sub(resolve(st, cam.target), cam.pos));
  return { ...cam, pos: r3(add(cam.pos, mul(dir, m))) };
}
/** Head and chest of a character standing at `feet` (floor-aware), in frame for the camera at both ends of a move? */
function framedThroughout(st: Stage, cams: Cam[], feet: Vec3, margin = 0.12): boolean {
  const y0 = st.floor?.(feet[0], feet[2]) ?? feet[1];
  return cams.every((cam) => {
    const t = resolve(st, cam.target);
    return [1.62, 1.3].every((h) => inFrame(cam.pos, t, cam.lens, [feet[0], y0 + h, feet[2]], margin));
  });
}

/** Is there room for both feet of a character at `p` that faces `towards`: one level of floor and nothing of the set on it? */
function roomToStand(st: Stage, p: Vec3, towards: Vec3): boolean {
  const y = floorAt(st.env, p[0], p[2]).y;
  const [ahead, left] = [facing(rotToward(p, towards)), side(rotToward(p, towards))];
  // the ground both shoes cover (m)
  return [-0.1, 0, 0.1, 0.2, 0.26].every((u) =>
    [-0.15, -0.075, 0, 0.075, 0.15].every((v) => {
      const [x, z] = [p[0] + ahead[0] * u + left[0] * v, p[2] + ahead[2] * u + left[2] * v];
      return objectAt(st.env, x, z) === null && floorAt(st.env, x, z).y === y;
    }),
  );
}

/**
 * A second character near `anchor` that the camera actually sees: candidates on a ring around the anchor, the one
 * closest to the preferred spot that has room to stand (not in a stool or a desk of the set), facing `screen`, and is in frame for the
 * whole move, at least 0.25 of a half-frame away from the subject's head and at most 0.4 m nearer the camera than the
 * subject. Where the furniture leaves no such spot, `foreground` looks closer to the camera, with the second character
 * at the edge of the frame and clear of the subject. Returns null to the preferred spot (the framing preflight and QC
 * then report it) rather than inventing an arbitrary position.
 */
function stageInFrame(st: Stage, cams: Cam[], subject: Vec3, preferred: Vec3, screen: Vec3, subjectRot?: number, foreground = false): Vec3 | null {
  const cam = cams[0];
  const t = resolve(st, cam.target);
  const sy = st.floor?.(subject[0], subject[2]) ?? 0;
  const subj = projectPoint(cam.pos, t, cam.lens, [subject[0], sy + 1.62, subject[2]]);
  const depth = (p: Vec3) => Math.hypot(p[0] - cam.pos[0], p[2] - cam.pos[2]);
  const candidates: Vec3[] = [];
  for (const r of foreground ? [0.8, 0.9, 1.0, 1.05, 1.1, 1.25] : [0.8, 1.0, 1.25, 1.5])
    for (let k = 0; k < 24; k++) candidates.push(r3([subject[0] + r * Math.sin((k / 24) * 2 * Math.PI), 0, subject[2] + r * Math.cos((k / 24) * 2 * Math.PI)]));
  const ok = candidates.filter((p) => {
    if (!framedThroughout(st, cams, p, 0.15) || !roomToStand(st, p, screen)) return false;
    // never ahead of the subject (that is where the console / work surface is)
    if (subjectRot !== undefined && (p[0] - subject[0]) * Math.sin(subjectRot) + (p[2] - subject[2]) * Math.cos(subjectRot) > 0.1) return false;
    const y = st.floor?.(p[0], p[2]) ?? 0;
    const q = projectPoint(cam.pos, t, cam.lens, [p[0], y + 1.62, p[2]]);
    return Math.abs(q.x - subj.x) >= (foreground ? 0.6 : 0.3) && depth(p) >= depth(subject) - (foreground ? 0.9 : 0.4);
  });
  if (framedThroughout(st, cams, preferred, 0.15) && roomToStand(st, preferred, screen)) return preferred;
  if (!ok.length) return null;
  return ok.sort((a, b) => Math.hypot(a[0] - preferred[0], a[2] - preferred[2]) - Math.hypot(b[0] - preferred[0], b[2] - preferred[2]))[0];
}

const facing = (rot: number): Vec3 => [Math.sin(rot), 0, Math.cos(rot)];
const side = (rot: number): Vec3 => [Math.cos(rot), 0, -Math.sin(rot)];
const rotToward = (from: Vec3, to: Vec3) => round(Math.atan2(to[0] - from[0], to[2] - from[2]));

function dolly(from: Cam, to: Cam, easing: 'easeInOutSine' | 'easeInOutCubic' | 'easeOutCubic' | 'easeInQuad' | 'linear' = 'easeInOutSine'): CameraRig {
  return { type: 'dolly', from: { position: from.pos, target: from.target }, to: { position: to.pos, target: to.target }, easing };
}
function lensFor(size: string, lens: number) {
  const [lo, hi] = lensGrammar[size] ?? [12, 200];
  return Math.min(hi, Math.max(lo, lens));
}

// ------------------------------------------------------------------ staging

interface Staging {
  size: ShotSpecSchema['camera']['size'];
  lens: number;
  rig: CameraRig;
  handheld: number;
  roll?: number;
  characters?: CharacterPlacement[];
  props?: PropPlacement[];
  tracks?: Record<string, Track>;
  sfx?: SfxCue[];
  ambience?: string[];
  musicCut?: number;
  what: string;
}

interface StageCtx {
  st: Stage;
  slot: Slot;
  dur: number;
  t: number; // tension
  preset: string;
  dark: boolean;
  key: Vec3;
  ctl: (name: keyof Stage['controls']) => string | null;
  climaxAt: number;
  climaxStyle: Structure['climax'];
  afterFlash: boolean;
  orderly: boolean;
  message: string;
  vars: Record<string, string>;
}

const holding = (c: StageCtx): CharacterPlacement['holding'] => (c.dark && environments[c.st.env].space === 'interior' ? 'flashlight' : 'tablet');

type CharacterPlacement = z.input<typeof CharacterPlacementZ>;
type PropPlacement = z.input<typeof PropPlacementZ>;
type SfxCue = z.input<typeof SfxCueZ>;
type ShotSpec = z.input<typeof ShotSpecZ>;
const flashlights = (on: boolean, ...who: string[]): Record<string, Track> => (on ? Object.fromEntries(who.map((w) => [`${w}.flashlight`, [[0, 1]] as Track])) : {});

const STAGING: Record<Intent, (c: StageCtx) => Staging> = {
  establish(c) {
    const ext = environments[c.st.env].space === 'exterior';
    const to = c.st.wide.to ?? push(c.st, c.st.wide.from, 0.6);
    const size = ext ? 'extreme-wide' : 'wide';
    return {
      size,
      lens: lensFor(size, c.st.wide.from.lens),
      rig: ext ? ({ ...dolly(c.st.wide.from, to), type: 'crane' } as CameraRig) : dolly(c.st.wide.from, to),
      handheld: 0.1,
      sfx: ext ? [{ id: 'wind-gust', at: 0.5, gain: -3 }] : [],
      what: `Establishing ${ext ? 'exterior' : 'interior'} of ${c.vars.site}.`,
    };
  },
  arrive(c) {
    const e = c.st.entrance;
    if (!e) return STAGING.survey(c);
    const [p0, ...path] = e.path;
    const dir = norm(sub(path[0], p0));
    const hold = holding(c);
    const back = sub(p0, mul(dir, 1.3));
    const last = path[path.length - 1];
    const lastRot = rotToward(path[path.length - 2] ?? p0, last);
    const techEnd = r3(add(last, add(mul(side(lastRot), 0.75), mul(facing(lastRot), -0.6))));
    const characters: CharacterPlacement[] = [
      { cast: 'lead', at: p0, rotationY: rotToward(p0, path[0]), holding: hold, expression: 'focus', actions: [{ clip: 'walk', start: 0, path, speed: 1.0 }] },
      {
        cast: 'tech',
        at: r3(back),
        rotationY: rotToward(back, path[0]),
        holding: hold,
        expression: 'neutral',
        actions: [{ clip: 'walk', start: 0.35, path: [...path.slice(0, -1), techEnd], speed: 1.05 }],
      },
    ];
    const tracks = flashlights(hold === 'flashlight', 'lead', 'tech');
    return {
      size: 'medium-wide',
      lens: lensFor('medium-wide', e.cam.lens),
      rig: dolly(e.cam, push(c.st, e.cam, 0.3)),
      handheld: 0.35,
      characters,
      tracks,
      sfx: [...(hold === 'flashlight' ? [{ id: 'flashlight-click', at: 0.1, gain: -2 }] : []), ...(c.st.sounds?.arrive ? [{ id: c.st.sounds.arrive, at: 0.05, gain: -4 }] : [])],
      what: `${c.vars.Team} walk in.`,
    };
  },
  survey(c) {
    const hold = holding(c);
    const from = c.st.wide.to ?? c.st.wide.from;
    // the lead stands ~3.2 m into the shot, slightly off-axis, so the figure gives the set its scale
    const ahead = norm([resolve(c.st, from.target)[0] - from.pos[0], 0, resolve(c.st, from.target)[2] - from.pos[2]]);
    const lens = lensFor('wide', from.lens + 2);
    const place = (into: number, off: number): Vec3 => r3([from.pos[0] + ahead[0] * into + ahead[2] * off, 0, from.pos[2] + ahead[2] * into - ahead[0] * off]);
    const cams = [
      { ...from, lens },
      { ...push(c.st, from, 0.8), lens },
    ];
    // … or at the nearest place to it that is not in the furniture
    const at =
      [0.45, -0.45, 0.6, -0.6, 0.8, -0.8]
        .flatMap((off) => [3.2, 3.4, 3.0, 3.6, 2.8, 4.0, 4.4].map((into) => place(into, off)))
        .find((p) => roomToStand(c.st, p, c.key) && framedThroughout(c.st, cams, p)) ?? place(3.2, 0.45);
    return {
      size: 'wide',
      lens,
      rig: dolly(from, push(c.st, from, 0.8)),
      handheld: 0.2,
      characters: [{ cast: 'lead', at, rotationY: rotToward(at, c.key), holding: hold, expression: 'focus', actions: [{ clip: 'look-around', start: 0.2 }] }],
      tracks: flashlights(hold === 'flashlight', 'lead'),
      what: 'The lead scans the room; the set is quiet but alive.',
    };
  },
  instrument(c) {
    const k = c.st.console!;
    const tracks: Record<string, Track> = {};
    const scr = c.ctl('screens');
    const sig = c.ctl('signal');
    if (scr)
      tracks[scr] = [
        [0, 0.3],
        [0.6, 1, 'easeOutExpo'],
      ];
    if (sig)
      tracks[sig] = [
        [0, round(c.t * 0.3)],
        [0.75, round(c.t * 0.35)],
        [0.9, round(Math.min(1, c.t + 0.3)), 'easeOutExpo'],
        [c.dur, round(c.t + 0.15 > 1 ? 1 : c.t + 0.15)],
      ];
    if (c.t >= 0.45)
      tracks['post.glitch'] = [
        [0, 0],
        [0.8, 0],
        [0.9, round(c.t * 0.9)],
        [1.25, 0.05],
        [c.dur, 0],
      ];
    return {
      size: 'insert',
      lens: lensFor('insert', k.insert.lens),
      rig: dolly(push(c.st, k.insert, -0.25), k.insert, 'easeOutCubic'),
      handheld: 0.12,
      tracks,
      sfx: [
        { id: 'relay-click', at: 0.6 },
        { id: c.t >= 0.45 ? 'signal-burst' : 'signal-blip', at: 0.85, gain: c.t >= 0.45 ? -2 : -4 },
      ],
      ambience: ['instrument-hum'],
      what: 'Insert: the main display comes alive with the reading.',
    };
  },
  operate(c) {
    const k = c.st.console!;
    const back = mul(facing(k.rot), -0.95);
    // behind and beside the operator — but only where the over-shoulder camera can see the second operator. If the
    // set's over-shoulder camera is too tight for two people (a portrait frame is narrow), pull it back and/or
    // open the lens within the medium range before giving up.
    const preferred = r3(add(add(k.stand, back), mul(side(k.rot), 0.75)));
    let ots = k.ots;
    let techAt: Vec3 = preferred;
    const cams: Array<[pull: number, lens: number]> = [
      [0, k.ots.lens],
      [0.5, k.ots.lens],
      [0.5, 28],
      [1.0, 28],
    ];
    search: for (const foreground of [false, true])
      for (const [pull, lens] of cams) {
        const cam = { ...push(c.st, k.ots, -pull), lens };
        const found = stageInFrame(c.st, [cam, push(c.st, cam, 0.3)], k.stand, preferred, k.screen, k.rot, foreground);
        if (found) {
          ots = cam;
          techAt = found;
          break search;
        }
      }
    const otsEnd = push(c.st, ots, 0.3);
    const tracks: Record<string, Track> = {};
    const scr = c.ctl('screens');
    const sig = c.ctl('signal');
    if (scr) tracks[scr] = [[0, 1]];
    if (sig)
      tracks[sig] = [
        [0, round(c.t * 0.6)],
        [c.dur, round(c.t * 0.85)],
      ];
    return {
      size: 'medium',
      lens: lensFor('medium', ots.lens),
      rig: dolly(ots, otsEnd),
      handheld: 0.25,
      characters: [
        { cast: 'lead', at: k.stand, rotationY: k.rot, expression: 'focus', actions: [{ clip: 'operate', start: 0, target: k.hands }] },
        { cast: 'tech', at: techAt, rotationY: rotToward(techAt, k.screen), holding: 'tablet', expression: 'focus', actions: [{ clip: 'look', start: 0.4, target: k.screen }] },
      ],
      tracks,
      sfx: [
        { id: 'typing', at: 0.1, duration: Math.max(1, c.dur - 0.6) },
        { id: 'console-beep', at: round(c.dur * 0.6), gain: -4 },
      ],
      ambience: ['instrument-hum'],
      what: 'The lead works the console; the second operator watches the screen from beside them.',
    };
  },
  discover(c) {
    const d = c.st.key.discover;
    const tracks: Record<string, Track> = {};
    const an = c.ctl('anomaly');
    if (an)
      tracks[an] = [
        [0, round(c.t * 0.5)],
        [c.dur, round(c.t * 0.75)],
      ];
    return {
      size: 'wide',
      lens: lensFor('wide', d.from.lens),
      rig: dolly(d.from, d.to, 'easeInOutCubic'),
      handheld: 0.2,
      tracks,
      sfx: [{ id: 'whoosh-low', at: 1.2, gain: -6 }],
      what: `The camera finds ${c.vars.thing}.`,
    };
  },
  examine(c) {
    const r = c.st.reaction;
    const head: Vec3 = [r.stand[0], 1.55, r.stand[2]];
    // three-quarter view from the side (never on the line to the source, which may be a bright object)
    const camPos = r3(add(add(head, mul(side(r.rot), 2.0)), mul(facing(r.rot), 0.9)));
    const cam: Cam = { pos: [camPos[0], 1.55, camPos[2]], target: [head[0], 1.25, head[2]], lens: 34 };
    return {
      size: 'medium-wide',
      lens: lensFor('medium-wide', 34),
      rig: dolly(cam, push(c.st, cam, 0.25)),
      handheld: 0.2,
      characters: [
        {
          cast: 'tech',
          at: r.stand,
          rotationY: r.rot,
          holding: 'scanner',
          expression: 'concern',
          actions: [
            { clip: 'examine', start: 0.2, end: 2.0 },
            { clip: 'point', start: 2.0, target: c.key },
          ],
        },
      ],
      sfx: [{ id: 'signal-blip', at: 0.6, gain: -6 }],
      what: 'The second operator examines the readings and points toward the source.',
    };
  },
  reaction(c) {
    const r = c.st.reaction;
    // "Lost profile": the stylised characters do not hold a frontal face close-up, so the reaction is read through
    // posture and the light of what they see. Camera beside and slightly behind the lead's right shoulder (the same
    // side of the line as the over-the-shoulder escalation that follows), ~110° off the face, a tight lens on head
    // and shoulders, looking past the head toward the source so its glow rims the face edge.
    const rot = rotToward(r.stand, c.key);
    const head: Vec3 = [r.stand[0], 1.6, r.stand[2]];
    // compose the head on a third with looking room toward the source: try aim points ahead of the face and keep
    // the one that puts the head nearest |x| = 0.35 of the half-frame, whole head with headgear (±0.2 m) inside the frame
    const at = (back: number, out: number, lens: number): Cam | null => {
      const p = r3(add(add(head, mul(facing(rot), -back)), mul(side(rot), out)));
      const pos: Vec3 = [p[0], 1.62, p[2]];
      let best: { cam: Cam; err: number } | null = null;
      for (const d of [0.1, 0.2, 0.3, 0.45, 0.6, 0.8]) {
        const a = r3(add(head, mul(facing(rot), d)));
        const cam: Cam = { pos, target: [a[0], 1.52, a[2]], lens };
        const q = projectPoint(pos, cam.target as Vec3, lens, head);
        const whole = [-0.2, 0.2].every((dx) => inFrame(pos, cam.target as Vec3, lens, add(head, mul(side(rot), dx)), 0.08));
        if (!q.inFront || !whole) continue;
        const err = Math.abs(Math.abs(q.x) - 0.35);
        if (!best || err < best.err) best = { cam, err };
      }
      return best?.cam ?? null;
    };
    let cam: Cam | null = null;
    for (const lens of [40, 50, 32])
      for (const back of [0.35, 0.5, 0.7])
        for (const out of [0.95, 1.15, 1.4]) {
          const k: Cam | null = cam ? null : at(back, out, lens);
          if (k && framedThroughout(c.st, [k, push(c.st, k, 0.1)], r.stand, 0.1)) cam = k;
        }
    // no fit (not the case in any stage table — tests/story-framing.test.ts): plain side view on the head; the framing
    // preflight reports it if it is still wrong
    const sideView = r3(add(add(head, mul(facing(rot), -0.5)), mul(side(rot), 1.15)));
    cam ??= { pos: [sideView[0], 1.62, sideView[2]], target: head, lens: 40 };
    const expr = c.t >= 0.75 ? 'fear' : c.t >= 0.55 ? 'awe' : 'concern';
    return {
      size: 'close',
      lens: lensFor('close', cam.lens),
      rig: dolly(cam, push(c.st, cam, 0.1)),
      handheld: 0.15,
      characters: [
        {
          cast: 'lead',
          at: r.stand,
          rotationY: rot,
          holding: holding(c) === 'flashlight' ? 'flashlight' : 'none',
          expression: expr,
          actions: [{ clip: 'stare', start: 0, target: c.key, expression: expr }],
        },
      ],
      tracks: flashlights(holding(c) === 'flashlight', 'lead'),
      sfx: c.t >= 0.65 ? [{ id: 'sting', at: 1.5, gain: -3 }] : [],
      what: 'Close, from beside the lead’s shoulder: they go still in the glow as they understand what they are seeing.',
    };
  },
  evidence(c) {
    const k = c.st.console!;
    const shotCam = k.evidence ?? k.insert;
    const near = push(c.st, shotCam, 0.18);
    const tracks: Record<string, Track> = {};
    const scr = c.ctl('screens');
    const sig = c.ctl('signal');
    if (scr) tracks[scr] = [[0, 1]];
    if (sig)
      tracks[sig] = [
        [0, round(c.t)],
        [c.dur * 0.5, 1],
        [c.dur, round(c.t)],
      ];
    tracks['post.glitch'] = [
      [0, 0],
      [1.4, 0],
      [1.5, 0.35],
      [1.7, 0],
      [c.dur, 0],
    ];
    if (environments[c.st.env].controls.countdown && c.t >= 0.6)
      tracks[`${c.st.scope}.countdown`] = [
        [0, 9.9],
        [c.dur, round(9.9 - c.dur * 1.1)],
      ];
    return {
      size: 'extreme-close',
      lens: lensFor('extreme-close', shotCam.lens + (k.evidence ? 0 : 12)),
      rig: dolly(shotCam, near, 'easeOutCubic'),
      handheld: 0.15,
      tracks,
      sfx: [
        { id: 'teleprinter', at: 0.4, duration: 1.4, gain: -8 },
        { id: 'signal-burst', at: 1.45, gain: -4 },
      ],
      ambience: ['instrument-hum'],
      what: 'Extreme close on the display: the pattern repeats.',
    };
  },
  escalate(c) {
    const r = c.st.reaction;
    const rot = rotToward(r.stand, c.key);
    const head: Vec3 = [r.stand[0], 1.62, r.stand[2]];
    // over the shoulder: the nearest camera offset (behind, beside) that keeps the lead's head and shoulder in
    // frame for the whole push-in; aim below a high source so the lead stays in the lower part of the frame
    const aim: PointRef = len(sub(c.key, head)) < 20 ? [c.key[0], Math.min(c.key[1], 1.9), c.key[2]] : c.key;
    const otsAt = (back: number, shoulder: number): Cam => {
      const p = r3(add(add(head, mul(facing(rot), -back)), mul(side(rot), shoulder)));
      return { pos: [p[0], 1.72, p[2]], target: aim, lens: 36 };
    };
    const offsets: Array<[number, number]> = [];
    for (const back of [1.0, 1.25, 1.5, 1.8]) for (const shoulder of [0.32, 0.45, 0.6]) offsets.push([back, shoulder]);
    const fit = offsets.find(([b, s]) => framedThroughout(c.st, [otsAt(b, s), push(c.st, otsAt(b, s), 0.35)], r.stand, 0.1));
    const cam: Cam = otsAt(...(fit ?? [1.0, 0.32]));
    const tracks: Record<string, Track> = {};
    const al = c.ctl('alarm');
    const fl = c.ctl('flicker');
    const an = c.ctl('anomaly');
    if (al)
      tracks[al] = [
        [0, 0],
        [0.8, 0],
        [0.9, 1, 'step'],
      ];
    if (fl)
      tracks[fl] = [
        [0, 0.3],
        [c.dur, 0.8],
      ];
    if (an)
      tracks[an] = [
        [0, round(c.t * 0.7)],
        [c.dur, round(c.t * 0.9), 'easeInQuad'],
      ];
    tracks['post.shake'] = [
      [0, 0.05],
      [c.dur, 0.25],
    ];
    return {
      size: 'medium-close',
      lens: lensFor('medium-close', 36),
      rig: dolly(cam, push(c.st, cam, 0.35), 'linear'),
      handheld: 0.6,
      roll: -4,
      characters: [
        {
          cast: 'lead',
          at: r.stand,
          rotationY: rot,
          holding: holding(c) === 'flashlight' ? 'flashlight' : 'none',
          expression: 'fear',
          actions: [
            { clip: 'stare', start: 0, target: c.key },
            { clip: 'startle', start: 0.95 },
          ],
        },
      ],
      tracks,
      sfx: [
        ...(al ? [{ id: c.st.sounds?.alarm ?? 'alarm', at: 0.9, duration: Math.max(1, c.dur - 0.9), gain: -4 }] : []),
        ...(c.ctl('flicker') ? [{ id: 'fluorescent-buzz', at: 0, duration: c.dur, gain: -8 }] : []),
      ],
      what: 'Over the lead’s shoulder toward the source as the alarms start.',
    };
  },
  climax(c) {
    const r = c.st.reaction;
    const rot = rotToward(r.stand, c.key);
    const t1 = c.climaxAt;
    const tech = r3(add(r.stand, mul(side(rot), 1.0)));
    // wide on both witnesses from behind (on the line from the source through them), close enough that
    // set dressing does not hide them
    const mid = add(r.stand, mul(side(rot), 0.5));
    const away = norm([mid[0] - c.key[0], 0, mid[2] - c.key[2]]);
    const from: Cam = { pos: r3([mid[0] + away[0] * 2.6 + away[2] * 0.5, 1.75, mid[2] + away[2] * 2.6 - away[0] * 0.5]), target: c.key, lens: 26 };
    const tracks: Record<string, Track> = {};
    const al = c.ctl('alarm');
    const fl = c.ctl('flicker');
    const an = c.ctl('anomaly');
    const pw = c.ctl('power');
    if (al) tracks[al] = [[0, 1]];
    if (fl) tracks[fl] = [[0, 0.8]];
    if (an)
      tracks[an] = [
        [0, round(c.t * 0.8)],
        [t1, 1, 'easeInQuad'],
      ];
    for (const [k, v] of Object.entries(c.st.climaxTracks ?? {})) tracks[k] = v;
    const sfx: SfxCue[] = [];
    let musicCut: number | undefined;
    if (c.climaxStyle === 'flash') {
      tracks['post.flash'] = [
        [0, 0],
        [t1 - 0.1, 0.05],
        [t1 + 0.25, 1, 'easeInExpo'],
        [c.dur, 1],
      ];
      tracks['post.shake'] = [
        [0, 0.1],
        [t1 - 0.2, 0.35],
        [t1 + 0.2, 1],
        [c.dur, 0.5],
      ];
      sfx.push({ id: 'device-charge', at: 0, duration: t1 + 0.2 }, { id: 'impact-boom', at: t1 + 0.2 }, { id: 'whiteout-ring', at: t1 + 0.25, duration: 3, gain: -8 });
      for (const id of c.st.sounds?.climax ?? []) sfx.push({ id, at: id === 'servo' ? 0.2 : round(t1 + 0.3), gain: -3 });
      musicCut = round(t1 + 0.2);
    } else if (c.climaxStyle === 'blackout') {
      if (pw)
        tracks[pw] = [
          [0, 0.8],
          [t1, 0.8],
          [t1 + 0.05, 0, 'step'],
        ];
      for (const k of ['screens', 'emergency'] as const) {
        const n = c.ctl(k);
        if (n)
          tracks[n] = [
            [0, k === 'screens' ? 1 : 0.4],
            [t1, k === 'screens' ? 1 : 0.4],
            [t1 + 0.05, 0, 'step'],
          ];
      }
      if (al) delete tracks[al];
      tracks['post.fade'] = [
        [0, 0],
        [t1, 0],
        [t1 + 0.08, 0.9, 'step'],
        [c.dur, 0.97],
      ];
      sfx.push({ id: 'relay-click', at: t1 }, { id: 'sub-drop', at: t1 + 0.05 });
      musicCut = round(t1);
    } else {
      tracks['post.glitch'] = [
        [0, 0.1],
        [t1, 0.6, 'easeInQuad'],
        [t1 + 0.4, 1],
      ];
      tracks['post.fade'] = [
        [0, 0],
        [t1 + 0.4, 0],
        [t1 + 0.45, 1, 'step'],
        [c.dur, 1],
      ];
      sfx.push({ id: 'static', at: 0.2, duration: t1 + 0.2, gain: -4 }, { id: 'signal-burst', at: t1 - 0.3 });
      musicCut = round(t1 + 0.4);
    }
    const hold = holding(c) === 'flashlight' ? 'flashlight' : 'none';
    return {
      size: 'wide',
      lens: lensFor('wide', from.lens - 2),
      rig: dolly(from, push(c.st, from, 0.5), 'easeInQuad'),
      handheld: 0.45,
      characters: [
        {
          cast: 'lead',
          at: r.stand,
          rotationY: rot,
          holding: hold,
          expression: 'fear',
          actions: [
            { clip: 'stare', start: 0, target: c.key },
            { clip: 'recoil', start: round(t1 - 0.1) },
          ],
        },
        {
          cast: 'tech',
          at: tech,
          rotationY: rotToward(tech, c.key),
          holding: hold,
          expression: 'fear',
          actions: [
            { clip: 'stare', start: 0, target: c.key },
            { clip: 'recoil', start: round(t1) },
          ],
        },
      ],
      tracks,
      sfx,
      ambience: ['device-drone'],
      musicCut,
      what:
        c.climaxStyle === 'blackout'
          ? 'Both stand frozen; every light in the room goes out at once.'
          : c.climaxStyle === 'cut'
            ? 'Both stare at the source; the recording tears and cuts out.'
            : 'Both stare at the source as it peaks in a blinding flash.',
    };
  },
  aftermath(c) {
    const r = c.st.reaction;
    const interior = environments[c.st.env].space === 'interior';
    const from0 = c.st.wide.to ?? c.st.wide.from;
    if (c.orderly)
      return {
        size: 'extreme-wide',
        lens: lensFor('extreme-wide', from0.lens),
        rig: dolly(from0, push(c.st, from0, 0.4), 'easeOutCubic'),
        handheld: 0.05,
        tracks: {},
        sfx: [],
        what: 'The room the next morning: lights on, everything in its place, nobody there.',
      };
    const props: PropPlacement[] = [
      { id: 'torch', asset: 'dropped-flashlight', at: r3(add(r.stand, [0.35, 0, 0.5])), rotationY: 2.2, scale: 1, params: {} },
      { id: 'case', asset: 'equipment-case', at: r3(add(r.stand, [-0.9, 0, 0.4])), rotationY: 0.4, scale: 1, params: {} },
    ];
    if (interior) props.push({ id: 'chair', asset: 'office-chair', at: r3(add(r.stand, [1.0, 0, -0.5])), rotationY: 0.7, scale: 1, params: { tipped: true } });
    const from = c.st.wide.to ?? c.st.wide.from;
    const tracks: Record<string, Track> = { 'torch.on': [[0, 1]] };
    if (c.afterFlash)
      tracks['post.flash'] = [
        [0, 1],
        [1.3, 0, 'easeOutCubic'],
      ];
    const dust = c.ctl('dust');
    if (dust) tracks[dust] = [[0, 0.8]];
    // emergency practicals keep the empty room readable
    const em = c.ctl('emergency');
    if (em) tracks[em] = [[0, 0.7]];
    const scr = c.ctl('screens');
    if (scr) tracks[scr] = [[0, 0.25]];
    return {
      size: 'extreme-wide',
      lens: lensFor('extreme-wide', from.lens),
      rig: dolly(from, push(c.st, from, 0.4), 'easeOutCubic'),
      handheld: 0.08,
      props,
      tracks,
      sfx: [],
      what: 'The empty set after the event: dropped equipment, one flashlight still burning.',
    };
  },
  artifact(c) {
    const a = c.st.artifact!;
    const tracks: Record<string, Track> = {};
    const scr = c.ctl('screens');
    if (scr) tracks[scr] = [[0, 0.6]];
    return {
      size: 'insert',
      lens: lensFor('insert', a.cam.lens),
      rig: dolly(push(c.st, a.cam, -0.3), a.cam, 'easeOutCubic'),
      handheld: 0.1,
      props: [
        {
          id: 'note',
          asset: 'teleprinter-note',
          at: a.at,
          rotationY: round(rotToward(resolve(c.st, a.at), a.cam.pos) + 0.13),
          scale: 1,
          params: { text: c.message, station: c.vars.station, date: c.vars.dotDate, time: c.vars.hour },
        },
      ],
      tracks,
      sfx: [{ id: 'paper', at: 0.2, gain: -6 }],
      what: `Insert: the recovered printout — "${c.message}"`,
    };
  },
};

// ------------------------------------------------------------------ assembly

export interface ComposeOptions {
  id: string;
  archiveNumber: number;
  topic: string;
  structure: Structure;
  world: World;
  seed: number;
  usedTitles?: string[];
  /** Fixed film title (the operator's), overriding the structure's title templates. */
  title?: string;
  alternatives?: Concept[];
  score?: number;
}

export interface Composition {
  spec: ProductionSpec;
  vars: Record<string, string>;
  concept: Concept;
}

/** Vocabulary for a structure × world × seed (used by concepts and the composer). */
export function storyVars(structure: Structure, world: World, seed: number, usedTitles: string[] = []): Record<string, string> {
  const rand = prng(seed);
  const station = STATION_NAMES[Math.floor(rand() * STATION_NAMES.length)];
  const year = world.era[0] + Math.floor(rand() * (world.era[1] - world.era[0] + 1));
  const future = year + 9 + Math.floor(rand() * 18);
  const month = Math.floor(rand() * 12);
  const day = 1 + Math.floor(rand() * 27);
  const hour = `0${1 + Math.floor(rand() * 4)}:${String(5 + Math.floor(rand() * 54)).padStart(2, '0')}`;
  const n = 3 + Math.floor(rand() * 9);
  const v = world.vocab;
  const vars: Record<string, string> = {
    station,
    year: String(year),
    future: String(future),
    hour,
    n: numberWords(n),
    month: MONTHS[month],
    day: String(day).padStart(2, '0'),
    dotDate: `${String(day).padStart(2, '0')}.${String(month + 1).padStart(2, '0')}.${year}`,
    region: v.region,
    team: v.team,
    teamLower: v.team.charAt(0).toLowerCase() + v.team.slice(1),
    thing: v.thing,
    instrument: v.instrument,
    room: v.room,
    purpose: v.purpose,
    siteNoun: v.siteNoun,
    leadRole: world.cast[0].role.toLowerCase(),
  };
  vars.site = fillTemplate(v.site, vars);
  const titles = structure.titles.map((t) => fillTemplate(t, vars));
  const fresh = titles.filter((t) => !usedTitles.some((u) => u.toLowerCase() === t.toLowerCase()));
  vars.title = (fresh.length ? fresh : titles)[Math.floor(rand() * (fresh.length || titles.length))];
  vars.message = structure.messages.length ? fillTemplate(structure.messages[Math.floor(rand() * structure.messages.length)], vars) : '';
  return vars;
}

export function conceptFor(structure: Structure, vars: Record<string, string>, score?: number): Concept {
  const f = (t: string) => fillTemplate(t, vars);
  return { title: vars.title, premise: f(structure.concept.premise), hook: f(structure.concept.hook), twist: f(structure.concept.twist), ending: f(structure.concept.ending), score };
}

function stageFor(world: World, where: Slot['where'], intent: Intent): Stage {
  // without an exterior, establishing shots move to the second interior; everything else stays in the main set
  const pick = where === 'exterior' ? (world.exterior ?? (intent === 'establish' ? (world.second ?? world.main) : world.main)) : where === 'second' ? (world.second ?? world.main) : world.main;
  let st = STAGES[pick];
  if (CONSOLE_INTENTS.includes(intent) && (!st.console || (intent === 'artifact' && !st.artifact))) st = STAGES[world.main];
  return st;
}

function presetFor(st: Stage, slot: Slot, afterClimax: boolean, orderly: boolean): string {
  if (slot.intent === 'climax') return st.presets.climax;
  if (!afterClimax && st.intentPresets?.[slot.intent]) return st.intentPresets[slot.intent]!;
  if (afterClimax && orderly) return st.presets.work;
  if (afterClimax || slot.intent === 'aftermath' || (slot.role === 'hook' && slot.intent === 'artifact')) return st.presets.after;
  if (slot.tension < 0.3) return st.presets.calm;
  if (slot.tension < 0.6) return st.presets.work;
  return st.presets.tense;
}

export function composeFilm(o: ComposeOptions): Composition {
  const { structure, world } = o;
  const vars = storyVars(structure, world, o.seed, o.usedTitles);
  if (o.title) vars.title = o.title;
  const concept = conceptFor(structure, vars, o.score);
  const archive = String(o.archiveNumber).padStart(3, '0');
  const total = structure.slots.reduce((a, s) => a + s.duration, 0);
  const climaxIndex = structure.slots.findIndex((s) => s.intent === 'climax');
  const keyPropEnvs = new Set<string>();

  const shots: ShotSpec[] = [];
  let usedEstablishCard = false;
  structure.slots.forEach((slot, i) => {
    const st = stageFor(world, slot.where, slot.intent);
    const afterClimax = climaxIndex >= 0 && i > climaxIndex;
    const preset = presetFor(st, slot, afterClimax, structure.aftermath === 'orderly');
    const key = resolve(st, st.key.point);
    const ctx: StageCtx = {
      st,
      slot,
      dur: slot.duration,
      t: slot.tension,
      preset,
      dark: DARK_PRESETS.has(preset),
      key,
      ctl: (name) => (st.controls[name] ? `${st.scope}.${st.controls[name]}` : null),
      climaxAt: round(slot.duration * 0.55),
      climaxStyle: structure.climax,
      afterFlash: i === climaxIndex + 1 && structure.climax === 'flash',
      orderly: structure.aftermath === 'orderly' && afterClimax,
      message: vars.message || 'NO FURTHER ENTRIES.',
      vars: { ...vars, Team: cap(vars.team) },
    };
    const sg = STAGING[slot.intent](ctx);
    if (st.floor) {
      const lift = (p: PointRef): PointRef => (Array.isArray(p) ? [p[0], st.floor!(p[0], p[2]), p[2]] : p);
      for (const ch of sg.characters ?? []) {
        ch.at = lift(ch.at);
        for (const a of ch.actions ?? []) if (a.path) a.path = a.path.map(lift);
      }
    }
    // a sealed, tinted visor hides the face: do not ask for expressions nobody can see
    for (const ch of sg.characters ?? []) {
      const def = characterLibrary[world.cast.find((m) => m.id === ch.cast)?.character ?? ''];
      if (def?.outfit.headgear === 'helmet-visor' && def.outfit.visor !== 'clear') {
        delete ch.expression;
        for (const a of ch.actions ?? []) delete a.expression;
      }
    }
    const props = [...(sg.props ?? [])];
    const tracks: Record<string, Track> = { ...(sg.tracks ?? {}) };
    const sfxCue: SfxCue[] = [];
    if (slot.cue === 'light-on') {
      const lamp = ctx.ctl('emergency') ?? ctx.ctl('alarm');
      if (lamp)
        tracks[lamp] = [
          [0, 0],
          [1.2, 0],
          [1.25, 0.9, 'step'],
        ];
      sfxCue.push({ id: 'relay-click', at: 1.2 });
    }
    // the key prop (e.g. the unit7 device) belongs to the set for the whole film
    if (st.key.prop) {
      keyPropEnvs.add(st.env);
      const kp = st.key.prop;
      props.unshift({
        id: 'key',
        asset: kp.asset,
        at: kp.at,
        rotationY: kp.rotationY ?? 0,
        scale: 1,
        params: Object.fromEntries(Object.entries(kp.params ?? {}).map(([k, v]) => [k, typeof v === 'string' ? fillTemplate(v, vars) : v])),
      });
      if (afterClimax || (slot.role === 'hook' && slot.intent === 'aftermath')) Object.assign(tracks, { 'key.present': [[0, 0]], 'key.scorch': [[0, 1]] });
      else if (slot.intent === 'climax') {
        const t1 = ctx.climaxAt;
        Object.assign(tracks, {
          'key.intensity': [
            [0, 0.85],
            [t1, 1, 'easeInQuad'],
          ],
          'key.spin': [
            [0, 1.2],
            [t1, 2],
          ],
        });
      } else
        tracks['key.intensity'] = [
          [0, round(0.2 + slot.tension * 0.6)],
          [slot.duration, round(0.25 + slot.tension * 0.65)],
        ];
    }
    // narration: the first variant that fits the shot (a climax line starts on the first frame)
    const at = slot.intent === 'climax' ? 0.05 : i === 0 ? 0.2 : 0.3;
    const budget = Math.floor((slot.duration - at) * pacing.wordsPerSecond);
    const variants = slot.lines.map((l) => fillTemplate(l, ctx.vars));
    const text = variants.find((l) => countWords(speakable(l)) <= budget) ?? [...variants].sort((a, b) => countWords(a) - countWords(b))[0];
    const spoken = speakable(text);
    const overlays: Overlay[] = [];
    if (i === 0) {
      overlays.push({ kind: 'archive-header', text: 'FUTURE ARCHIVE', sub: `FILE ${archive}`, at: 0, duration: round(total) });
      overlays.push({ kind: 'timestamp', text: `${vars.day} ${vars.month} ${vars.year}  ${vars.hour}`, at: 0.9, duration: round(Math.min(2.4, slot.duration - 1)) });
    }
    if (slot.intent === 'establish' && !usedEstablishCard) {
      usedEstablishCard = true;
      overlays.push({ kind: 'location-card', text: vars.site.toUpperCase(), sub: `${vars.region.toUpperCase()} · ${vars.year}`, at: 0.5, duration: round(Math.min(3.2, slot.duration - 0.6)) });
    }
    const last = i === structure.slots.length - 1;
    if (slot.intent === 'artifact' && (last || i === 0))
      overlays.push({ kind: 'file-stamp', text: `RECOVERED DOCUMENT · ${vars.day} ${vars.month} ${vars.year}`, at: 0.5, duration: last ? 2.0 : round(slot.duration - 1) });
    if (last) {
      overlays.push({ kind: 'end-card', text: `ARCHIVE ${archive} — ${vars.title.toUpperCase()}`, sub: 'FILE STATUS: OPEN', at: round(slot.duration - 1.4), duration: 1.4 });
      tracks['post.fade'] = [
        [0, 0],
        [round(slot.duration - 1.4), 0],
        [round(slot.duration - 0.6), 0.72, 'easeInOutSine'],
      ];
    }
    const sfx = [...(sg.sfx ?? []), ...sfxCue];
    if (last) sfx.push({ id: 'sub-drop', at: round(slot.duration - 1.6), gain: 0 }, { id: 'signal-blip', at: round(slot.duration - 0.45), gain: -3 });
    const amb = [...(environments[st.env].defaultAmbience ?? []), ...(sg.ambience ?? []), ...(/storm/.test(preset) ? (st.sounds?.storm ?? []) : [])];
    if (keyPropEnvs.has(st.env) && st.key.prop?.asset === 'unit7' && !afterClimax) amb.push('device-drone');
    const next = structure.slots[i + 1];
    const transition =
      slot.intent === 'establish' && next
        ? { type: 'dissolve' as const, duration: 0.5 }
        : afterClimax && slot.intent === 'aftermath' && next
          ? { type: 'dissolve' as const, duration: 0.4 }
          : { type: 'cut' as const, duration: 0 };
    const envParams = Object.fromEntries(Object.entries(world.params[st.env] ?? {}).map(([k, v]) => [k, fillTemplate(v, vars)]));
    shots.push({
      id: `S${String(i + 1).padStart(2, '0')}`,
      beat: ROLE_BEAT[slot.role],
      duration: slot.duration,
      description: `${cap(slot.role)} · ${slot.intent}: ${sg.what}`,
      environment: { template: st.env, params: envParams },
      props,
      characters: sg.characters ?? [],
      camera: { size: sg.size, lens: sg.lens, rig: sg.rig, handheld: sg.handheld, roll: sg.roll ?? 0, dof: 'auto' },
      lighting: {
        preset,
        exposure:
          st.exposure?.[`${slot.intent}@${preset}`] ??
          st.exposure?.[slot.intent] ??
          (slot.intent === 'aftermath' ? 1.45 : slot.intent === 'reaction' ? 1.3 : slot.intent === 'artifact' && !DARK_PRESETS.has(preset) ? 0.8 : DARK_PRESETS.has(preset) ? 1.15 : 1.05),
      },
      tracks,
      narration: [{ text, ...(spoken !== text ? { spoken } : {}), at }],
      audio: {
        ambience: [...new Set(amb)],
        sfx,
        musicIntensity: slot.intent === 'climax' ? 1 : round(0.15 + slot.tension * 0.7),
        footsteps: true,
        ...(sg.musicCut !== undefined ? { musicCut: sg.musicCut } : {}),
      },
      overlays,
      transitionOut: last ? { type: 'cut', duration: 0 } : transition,
      story: { role: slot.role, intent: slot.intent, tension: slot.tension },
    });
  });

  const raw = {
    schemaVersion: 1,
    id: o.id,
    archiveNumber: o.archiveNumber,
    title: vars.title,
    topic: o.topic,
    logline: `${concept.premise} ${concept.twist}`,
    concept,
    alternatives: o.alternatives ?? [],
    setting: { location: `${vars.site}, ${vars.region}`, era: `${cap(vars.month.toLowerCase())} ${vars.year}`, description: world.vocab.setting },
    cast: world.cast,
    // one narrator for the whole series (config/series.json) — the voice is part of the series identity
    voice: { ...loadSeriesConfig().narrator },
    music: { cue: structure.music, seed: (o.seed % 97) + 1 },
    seed: o.seed,
    structure: structure.id,
    world: world.id,
    shots,
  };
  return { spec: parseProductionSpec(raw), vars, concept };
}
