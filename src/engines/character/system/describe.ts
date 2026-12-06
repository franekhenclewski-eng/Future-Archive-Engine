/**
 * Body proportion engine, narrative input (docs/character-system/BODY_PROPORTION_ENGINE.md): a structured description
 * ("tall adult male ~30, athletic, broad shoulders, narrow waist, long limbs, moderately muscular") → normalised body
 * parameters of a character spec, with a record of which words set which parameter.
 *
 * Interpreter `fae-describe@1.0.0`. Deterministic: a fixed vocabulary of phrases, longest match first, each mapped to
 * explicit parameter values. Nothing is guessed: a parameter no phrase sets keeps the neutral value (0.5, 0 SD), the
 * height falls back to the reference mean of the skeletal form, and every word the vocabulary does not know is
 * reported (`unknown`). Conflicting phrases ("slim … heavy") are an error, not an average. The result is an ordinary
 * spec body: it is validated (schema, proportion plausibility) like a hand-written one.
 *
 * The reference statures are engineering values for adults (not a survey): mean 1.76 m / SD 0.07 m (skeletal form 1)
 * and 1.63 m / SD 0.065 m (form 0), interpolated in between. "Tall" is +1.3 SD; "very" scales a phrase by 1.5 (very tall
 * +1.95 SD), "slightly" by 0.5.
 */
import type { BodySpec } from './spec.js';

export const INTERPRETER = 'fae-describe@1.0.0';

const STATURE = { mean: [1.63, 1.76], sd: [0.065, 0.07] } as const;
const lerp = (a: readonly [number, number], t: number) => a[0] + (a[1] - a[0]) * t;
const r3 = (x: number) => Math.round(x * 1000) / 1000;

type Param =
  | 'skeletalForm'
  | 'heightSd'
  | 'age'
  | 'build'
  | 'muscularity'
  | 'frame'
  | 'posture'
  | 'asymmetry'
  | `variation.${'legLength' | 'armLength' | 'shoulderWidth' | 'hipWidth' | 'neckLength' | 'headSize' | 'handSize' | 'footSize' | 'fingerLength' | 'fingerThickness'}`
  | `shape.${'chest' | 'waist' | 'hips' | 'vShape'}`;

interface Rule {
  /** regular expression source, matched on word boundaries against the lower-cased text */
  re: string;
  set: Partial<Record<Param, number | string>>;
  /** SD and unit values here are scaled by an intensifier before the phrase ("very", "slightly") */
  scalable?: boolean;
}

/** The vocabulary. Order does not matter: longer matches win, every match consumes its words. */
const RULES: Rule[] = [
  // skeletal form (a body-shape axis only)
  { re: '(?:adult )?(?:male|man|masculine)', set: { skeletalForm: 1 } },
  { re: '(?:adult )?(?:female|woman|feminine)', set: { skeletalForm: 0 } },
  { re: 'androgynous', set: { skeletalForm: 0.5 } },
  // stature
  { re: 'tall', set: { heightSd: 1.3 }, scalable: true },
  { re: 'short(?: stature)?', set: { heightSd: -1.3 }, scalable: true },
  { re: 'petite', set: { heightSd: -1.8, frame: 0.3 } },
  { re: 'average height|medium height', set: { heightSd: 0 } },
  // age
  { re: 'young adult', set: { age: 25 } },
  { re: 'middle[- ]aged', set: { age: 50 } },
  { re: 'elderly|older', set: { age: 70 } },
  // adiposity (build)
  { re: 'slim|slender|lean|thin|skinny', set: { build: 0.2 }, scalable: true },
  { re: 'average build|medium build', set: { build: 0.5 } },
  { re: 'stocky|solid', set: { build: 0.65, frame: 0.6 } },
  { re: 'heavy(?:set)?|overweight|large build|plump|chubby', set: { build: 0.8 }, scalable: true },
  { re: 'obese', set: { build: 0.95 } },
  // muscularity
  { re: 'athletic', set: { muscularity: 0.68, build: 0.35, 'shape.vShape': 0.5 } },
  { re: 'muscular|strong|powerful', set: { muscularity: 0.85 }, scalable: true },
  { re: 'bodybuilder', set: { muscularity: 1, 'shape.vShape': 1.5 } },
  { re: 'untrained|soft|weak', set: { muscularity: 0.25 } },
  // girdles and torso shape
  { re: 'broad shoulders|broad-shouldered|wide shoulders', set: { frame: 0.8, 'variation.shoulderWidth': 1 }, scalable: true },
  { re: 'narrow shoulders|narrow-shouldered|sloping shoulders', set: { frame: 0.25, 'variation.shoulderWidth': -1 }, scalable: true },
  { re: 'wide hips|broad hips|curvy', set: { 'variation.hipWidth': 1, 'shape.hips': 1 }, scalable: true },
  { re: 'narrow hips', set: { 'variation.hipWidth': -1, 'shape.hips': -0.8 }, scalable: true },
  { re: 'narrow waist|small waist|slim waist', set: { 'shape.waist': -1.2 }, scalable: true },
  { re: 'thick waist|wide waist|belly|pot belly|paunch', set: { 'shape.waist': 1.3 }, scalable: true },
  { re: 'v[- ]shaped?(?: torso| back)?|v[- ]taper', set: { 'shape.vShape': 1.5 }, scalable: true },
  { re: 'broad chest|barrel chest|deep chest', set: { 'shape.chest': 1.2 }, scalable: true },
  { re: 'flat chest|narrow chest', set: { 'shape.chest': -1 }, scalable: true },
  // limbs
  { re: 'long limbs|long-limbed|lanky', set: { 'variation.legLength': 1, 'variation.armLength': 1 }, scalable: true },
  { re: 'short limbs', set: { 'variation.legLength': -1, 'variation.armLength': -1 }, scalable: true },
  { re: 'long legs|long-legged', set: { 'variation.legLength': 1.5 }, scalable: true },
  { re: 'short legs|short-legged', set: { 'variation.legLength': -1.5 }, scalable: true },
  { re: 'long arms', set: { 'variation.armLength': 1.5 }, scalable: true },
  { re: 'short arms', set: { 'variation.armLength': -1.5 }, scalable: true },
  { re: 'long neck', set: { 'variation.neckLength': 1.5 }, scalable: true },
  { re: 'short neck|thick neck', set: { 'variation.neckLength': -1.5 }, scalable: true },
  { re: 'large head|big head', set: { 'variation.headSize': 1.5 }, scalable: true },
  { re: 'small head', set: { 'variation.headSize': -1.5 }, scalable: true },
  { re: 'large hands|big hands', set: { 'variation.handSize': 1.5 }, scalable: true },
  { re: 'small hands|delicate hands', set: { 'variation.handSize': -1.5 }, scalable: true },
  { re: 'long fingers', set: { 'variation.fingerLength': 1.5 }, scalable: true },
  { re: 'short fingers|stubby fingers', set: { 'variation.fingerLength': -1.5 }, scalable: true },
  { re: 'thick fingers', set: { 'variation.fingerThickness': 1.5 }, scalable: true },
  { re: 'large feet|big feet', set: { 'variation.footSize': 1.5 }, scalable: true },
  { re: 'small feet', set: { 'variation.footSize': -1.5 }, scalable: true },
  // posture and symmetry
  { re: 'upright|erect posture', set: { posture: 'upright' } },
  { re: 'stooped|hunched', set: { posture: 'stooped' } },
  { re: 'relaxed posture', set: { posture: 'relaxed' } },
  { re: 'asymmetric(?:al)?|uneven', set: { asymmetry: 0.6 }, scalable: true },
];

const INTENSIFIER: Record<string, number> = { very: 1.5, extremely: 1.8, quite: 1.2, fairly: 0.8, moderately: 0.6, somewhat: 0.6, slightly: 0.5, a_little: 0.5 };
/** words that carry no body information (articles, joiners) */
const FILLER = new Set([
  'a',
  'an',
  'the',
  'and',
  'with',
  'of',
  'in',
  'build',
  'body',
  'adult',
  'person',
  'years',
  'year',
  'old',
  'aged',
  'age',
  'around',
  'about',
  'his',
  'her',
  'their',
  'early',
  'late',
  'mid',
  'proportions',
  'realistic',
  'human',
]);

/** Split a pattern at its top-level `|` (not inside groups). */
function topLevelAlternatives(re: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of re) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === '|' && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

export interface Interpretation {
  interpreter: typeof INTERPRETER;
  text: string;
  body: BodySpec;
  /** which phrase set which parameter (after intensifiers) */
  matched: Array<{ phrase: string; set: Partial<Record<Param, number | string>> }>;
  /** words the vocabulary does not know (ignored, listed so nothing is dropped silently) */
  unknown: string[];
  /** parameters no phrase set, with the neutral value used */
  defaults: string[];
  errors: string[];
}

/** Interpret a structured body description. `explicit` values (a direct parameter) override the description. */
export function interpretDescription(text: string, explicit: Partial<BodySpec> = {}): Interpretation {
  let rest = ` ${text
    .toLowerCase()
    .replace(/[,;.()!?]/g, ' ')
    .replace(/\s+/g, ' ')} `;
  const matched: Interpretation['matched'] = [];
  const errors: string[] = [];
  const values: Partial<Record<Param, number | string>> = {};
  const source: Partial<Record<Param, string>> = {};
  const numbers: Partial<Record<Param, number>> = {};

  // explicit numbers: stature in m / cm, age ("~30", "30 years", "in his 40s")
  const take = (re: RegExp, f: (m: RegExpMatchArray) => void) => {
    const m = rest.match(re);
    if (!m) return;
    f(m);
    rest = rest.replace(m[0], ' ');
  };
  let heightM: number | undefined;
  take(/ (\d\.\d{1,2}) ?m /, (m) => (heightM = Number(m[1])));
  take(/ (\d{3}) ?cm /, (m) => (heightM = Number(m[1]) / 100));
  take(/ (?:in (?:his|her|their) )?(?:early |mid |late )?(\d)0s /, (m) => (numbers.age = Number(m[1]) * 10 + 5));
  take(/ ~ ?(\d{2}) | (\d{2}) ?(?:years|yrs|y\/o|year[- ]old) /, (m) => (numbers.age = Number(m[1] ?? m[2])));
  for (const [k, v] of Object.entries(numbers)) {
    values[k as Param] = v;
    source[k as Param] = 'number';
  }

  // phrases: repeatedly apply the longest match anywhere in the remaining text
  const rules = RULES.flatMap((r) => topLevelAlternatives(r.re).map((alt) => ({ re: new RegExp(` (?:(very|extremely|quite|fairly|moderately|somewhat|slightly|a little) )?(${alt}) `), r })));
  for (;;) {
    let best: { m: RegExpMatchArray; r: Rule } | null = null;
    for (const { re, r } of rules) {
      const m = rest.match(re);
      if (m && (!best || m[2].length > best.m[2].length)) best = { m, r };
    }
    if (!best) break;
    const { m, r } = best;
    {
      const k = r.scalable && m[1] ? INTENSIFIER[m[1].replace(' ', '_')] : 1;
      const set: Partial<Record<Param, number | string>> = {};
      for (const [p, v] of Object.entries(r.set) as Array<[Param, number | string]>) {
        // intensifiers scale SD values (and asymmetry) from 0, and pull unit values away from (or towards) 0.5
        const sd = p.includes('.') || p === 'heightSd';
        const zero = sd || p === 'asymmetry';
        const scaled = typeof v === 'number' && k !== 1 ? (zero ? v * k : 0.5 + (v - 0.5) * k) : v;
        const val = typeof scaled === 'number' ? r3(Math.min(sd ? 2.5 : 1, Math.max(sd ? -2.5 : 0, scaled))) : scaled;
        if (values[p] !== undefined && values[p] !== val && source[p] !== 'number') {
          const prev = source[p]!;
          // the same direction strengthens; opposite directions conflict
          const a = typeof values[p] === 'number' ? (values[p] as number) - (zero ? 0 : 0.5) : 0;
          const b = typeof val === 'number' ? val - (zero ? 0 : 0.5) : 0;
          if (typeof val !== 'number' || Math.sign(a) !== Math.sign(b)) errors.push(`"${m[0].trim()}" contradicts "${prev}" (${p})`);
          else if (Math.abs(b) > Math.abs(a)) {
            values[p] = val;
            source[p] = m[0].trim();
            set[p] = val;
          }
          continue;
        }
        if (source[p] === 'number') continue;
        values[p] = val;
        source[p] = m[0].trim();
        set[p] = val;
      }
      matched.push({ phrase: m[0].trim(), set });
      rest = rest.replace(m[0], ' ');
    }
  }
  const unknown = rest
    .split(' ')
    .filter((w) => w && !FILLER.has(w) && !/^\d+$/.test(w))
    .filter((w, i, a) => a.indexOf(w) === i);

  const form = (explicit.skeletalForm ?? values.skeletalForm) as number | undefined;
  const t = form ?? 0.5;
  const height = explicit.height ?? (heightM !== undefined ? heightM : r3(lerp(STATURE.mean, t) + ((values.heightSd as number) ?? 0) * lerp(STATURE.sd, t)));
  const variation: Record<string, number> = {};
  const shape: Record<string, number> = {};
  for (const [k, v] of Object.entries(values)) {
    if (k.startsWith('variation.')) variation[k.slice(10)] = v as number;
    if (k.startsWith('shape.')) shape[k.slice(6)] = v as number;
  }
  const defaults: string[] = [];
  const pick = (k: 'build' | 'muscularity' | 'frame') => {
    if (explicit[k] !== undefined) return explicit[k]!;
    if (values[k] === undefined) defaults.push(`${k} 0.5`);
    return (values[k] as number) ?? 0.5;
  };
  if (form === undefined) defaults.push('skeletalForm (drawn from the seed)');
  if (heightM === undefined && values.heightSd === undefined && explicit.height === undefined) defaults.push(`height ${height} m (reference mean)`);
  const body: BodySpec = {
    height,
    build: pick('build'),
    muscularity: pick('muscularity'),
    frame: pick('frame'),
    ...(form !== undefined ? { skeletalForm: form } : {}),
    ...((explicit.age ?? values.age) ? { age: (explicit.age ?? values.age) as number } : {}),
    ...((explicit.posture ?? values.posture) ? { posture: (explicit.posture ?? values.posture) as BodySpec['posture'] } : {}),
    ...(Object.keys(variation).length || explicit.variation ? { variation: { ...variation, ...explicit.variation } } : {}),
    ...(Object.keys(shape).length || explicit.shape ? { shape: { ...shape, ...explicit.shape } } : {}),
    ...((explicit.asymmetry ?? values.asymmetry) ? { asymmetry: (explicit.asymmetry ?? values.asymmetry) as number } : {}),
  };
  if (height < 1.4 || height > 2.1) errors.push(`height ${height} m is outside the adult range 1.4–2.1 m`);
  return { interpreter: INTERPRETER, text, body, matched, unknown, defaults, errors };
}
