/**
 * Story Engine — topic → analysis → concepts → selection → draft spec.
 *
 * This is a deterministic, rule-based generator (no paid model calls). It
 * produces a *draft* that a human (or an LLM through `StoryModel`, once one is
 * approved and configured) refines before script approval. Concepts are
 * constrained to what the 3D library can actually stage, so every draft it
 * emits validates and renders.
 *
 * Production templates are shot grammars with text slots. Today there is one:
 * "station-anomaly" (remote station, a found device, an impossible date, a
 * countdown, a disappearance). New templates are added together with the
 * environments/props they need — see docs/ARCHITECTURE.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseProductionSpec, type Concept, type ProductionSpec } from '../../core/schema.js';
import { hashString, prng } from '../../core/math.js';
import { countWords } from './text.js';

// ------------------------------------------------------------------ topic analysis

export interface TopicAnalysis {
  topic: string;
  keywords: string[];
  /** Real-world year in which the archive file takes place. */
  year: number;
  /** Impossible year attached to the anomaly. */
  anomalyYear: number;
  motifs: Array<'signal' | 'device' | 'time' | 'disappearance' | 'isolation'>;
  template: 'station-anomaly';
  /** 0–1: how well the topic maps onto assets that exist in the 3D library. */
  feasibility: number;
  notes: string[];
}

const LEXICON: Record<TopicAnalysis['motifs'][number], string[]> = {
  signal: ['signal', 'transmission', 'radio', 'frequency', 'broadcast', 'message', 'static', 'receiver', 'antenna', 'code'],
  device: ['device', 'machine', 'artifact', 'object', 'box', 'instrument', 'prototype', 'unit', 'engine'],
  time: ['future', 'past', 'not yet', 'before', 'years', 'tomorrow', 'time', 'date', 'built yet', 'ahead'],
  disappearance: ['vanish', 'missing', 'disappear', 'gone', 'lost', 'never returned', 'empty'],
  isolation: ['remote', 'abandoned', 'outpost', 'station', 'polar', 'arctic', 'antarctic', 'ice', 'base', 'lab', 'research'],
};
const STOP = new Set('a an the of and or to in on at for from with by is was were be been it its that this which who as into not yet has have had'.split(' '));

export function analyzeTopic(topic: string, seed = hashString(topic)): TopicAnalysis {
  const t = topic.toLowerCase();
  const rand = prng(seed);
  const motifs = (Object.keys(LEXICON) as TopicAnalysis['motifs']).filter((m) => LEXICON[m].some((w) => t.includes(w)));
  const years = [...topic.matchAll(/\b(1[89]\d\d|20\d\d)\b/g)].map((m) => Number(m[1]));
  const year = years.find((y) => y < 2000) ?? 1971 + Math.floor(rand() * 18); // analog era suits the station template
  const anomalyYear = years.find((y) => y > year + 10) ?? Math.max(2031, year + 38 + Math.floor(rand() * 14));
  const keywords = [
    ...new Set(
      t
        .replace(/[^a-z0-9\s-]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 3 && !STOP.has(w)),
    ),
  ].slice(0, 12);
  const notes: string[] = [];
  const fit = ['signal', 'device', 'isolation'].filter((m) => motifs.includes(m as never)).length;
  const feasibility = Math.min(1, 0.45 + fit * 0.17 + (motifs.includes('time') ? 0.04 : 0));
  if (!motifs.includes('isolation')) notes.push('No location cue found — staged in the remote listening-station set (only interior/exterior sets in the library).');
  if (!motifs.includes('signal')) notes.push('No signal motif — the anomaly is expressed through the station instruments anyway.');
  if (feasibility < 0.7) notes.push('Low library fit: consider adding an environment/prop template for this topic before production.');
  return { topic, keywords, year, anomalyYear, motifs: motifs.length ? motifs : ['device'], template: 'station-anomaly', feasibility, notes };
}

// ------------------------------------------------------------------ concepts

/** Narration slots of the station-anomaly template, one per shot. Word budgets keep the VO inside each shot. */
interface Slots {
  title: string;
  station: string;
  region: string;
  abandonedYears: number;
  team: string; // S03 line
  object: string; // "machine"
  revelation: string; // S06 line
  plateLine: string; // S07 caption text
  plateSpoken: string;
  pattern: string; // S08 line
  climax: string; // S09 line (the impact)
  aftermath: string; // S10 line
  message: string; // note text
  premise: string;
  hook: string;
  twist: string;
  ending: string;
}

const STATIONS = ['Meridian', 'Kessel', 'Halvard', 'Norrland', 'Vesper', 'Calder', 'Ostrova', 'Tamsin'];
const REGIONS = ['Northern Ice Shelf', 'Kara Sea Coast', 'Lomonosov Ridge', 'Queen Maud Plateau', 'Svalbard Interior'];
const MESSAGES = ['DO NOT BUILD IT.', 'DO NOT ANSWER.', 'STOP THE COUNT.', 'WE WERE TOO LATE.', 'IT IS ALREADY HERE.'];

interface Archetype {
  id: string;
  title: (a: TopicAnalysis, s: string) => string;
  fill: (a: TopicAnalysis, s: string, msg: string) => Omit<Slots, 'title' | 'station' | 'region' | 'abandonedYears' | 'message'>;
  /** Hand-tuned priors for hook strength / mystery / fit with the motifs. */
  hook: number;
  mystery: number;
  motifBonus: TopicAnalysis['motifs'];
}

const yearWords = (y: number) => {
  const ones = [
    '',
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
  const tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
  const two = (n: number) => (n < 20 ? ones[n] : tens[Math.floor(n / 10)] + (n % 10 ? '-' + ones[n % 10] : ''));
  const hi = Math.floor(y / 100);
  const lo = y % 100;
  if (y >= 2000 && y < 2010) return `two thousand${lo ? ' ' + ones[lo] : ''}`;
  return `${two(hi)} ${lo === 0 ? 'hundred' : lo < 10 ? 'oh ' + ones[lo] : two(lo)}`;
};
export { yearWords };

const ARCHETYPES: Archetype[] = [
  {
    id: 'countdown',
    title: () => 'The Last Signal',
    hook: 0.9,
    mystery: 0.85,
    motifBonus: ['signal', 'device', 'time'],
    fill: (a, st, msg) => ({
      team: 'A recovery team was sent to shut it down.',
      object: 'machine',
      revelation: 'It was on no inventory. No one had built it.',
      plateLine: `Its serial plate read: assembled, ${a.anomalyYear}.`,
      plateSpoken: `Its serial plate read. Assembled. ${cap(yearWords(a.anomalyYear))}.`,
      pattern: "The signal wasn't a message. It was a countdown.",
      climax: 'And then it reached zero.',
      aftermath: 'By morning, the machine was gone. So was the team.',
      premise: `In ${a.year} a recovery team reaches ${st} Station and finds every receiver wired to an unknown machine broadcasting a signal.`,
      hook: "A dead station's oscilloscope erupts with a structured signal.",
      twist: `The machine's serial plate is dated ${a.anomalyYear} — the signal is a countdown.`,
      ending: `The machine and the team vanish; a teleprinter note reads ${msg}`,
    }),
  },
  {
    id: 'reply',
    title: () => 'The Unsent Reply',
    hook: 0.8,
    mystery: 0.8,
    motifBonus: ['signal', 'time'],
    fill: (a, st, msg) => ({
      team: 'Two engineers were sent to switch it off.',
      object: 'transmitter',
      revelation: 'It was answering a call no one had made yet.',
      plateLine: `Its serial plate was dated ${a.anomalyYear}.`,
      plateSpoken: `Its serial plate was dated ${yearWords(a.anomalyYear)}.`,
      pattern: 'Each reply arrived before the question.',
      climax: 'Then the last reply came in.',
      aftermath: 'When the relief crew landed, the room was empty.',
      premise: `Engineers sent to ${st} Station find a transmitter replying to messages that have not been sent.`,
      hook: 'A silent station starts transmitting replies.',
      twist: `Every reply is timestamped ${a.anomalyYear}.`,
      ending: `The engineers vanish mid-shift; the printer holds the last reply: ${msg}`,
    }),
  },
  {
    id: 'inventory',
    title: () => 'Inventory Error',
    hook: 0.7,
    mystery: 0.75,
    motifBonus: ['device', 'disappearance'],
    fill: (a, st, msg) => ({
      team: 'An inventory team was sent to close it.',
      object: 'device',
      revelation: 'It matched no drawing, no crate, no manifest.',
      plateLine: `Its plate listed a delivery date: ${a.anomalyYear}.`,
      plateSpoken: `Its plate listed a delivery date. ${cap(yearWords(a.anomalyYear))}.`,
      pattern: 'And it was counting toward something.',
      climax: 'And then the count ended.',
      aftermath: 'The next audit found the station empty.',
      premise: `An inventory team at ${st} Station finds a device that appears on no manifest.`,
      hook: 'A station that should be dead is drawing power.',
      twist: `The device is due to be delivered in ${a.anomalyYear}.`,
      ending: `Only the audit sheet remains, with one line added: ${msg}`,
    }),
  },
];

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export interface ScoredConcept extends Concept {
  archetype: string;
  slots: Slots;
  breakdown: { hook: number; mystery: number; motifFit: number; feasibility: number; vo: number; repeatPenalty: number };
}

/** Score = weighted hook strength, mystery, motif fit, staging feasibility and narration fit. */
export function generateConcepts(a: TopicAnalysis, seed: number, usedTitles: string[] = []): ScoredConcept[] {
  const rand = prng(seed);
  const station = STATIONS[Math.floor(rand() * STATIONS.length)];
  const region = REGIONS[Math.floor(rand() * REGIONS.length)];
  const abandonedYears = 4 + Math.floor(rand() * 9);
  return ARCHETYPES.map((arch, i) => {
    const message = MESSAGES[(Math.floor(rand() * MESSAGES.length) + i) % MESSAGES.length];
    const f = arch.fill(a, station, message);
    const slots: Slots = { ...f, title: arch.title(a, station), station, region, abandonedYears, message };
    const motifFit = arch.motifBonus.filter((m) => a.motifs.includes(m)).length / arch.motifBonus.length;
    const longest = Math.max(...[slots.revelation, slots.plateLine, slots.pattern, slots.aftermath].map(countWords));
    const vo = longest <= 10 ? 1 : 0.7;
    const breakdown = {
      hook: arch.hook,
      mystery: arch.mystery,
      motifFit,
      feasibility: a.feasibility,
      vo,
      repeatPenalty: usedTitles.some((t) => t.toLowerCase() === slots.title.toLowerCase()) ? 0.25 : 0,
    };
    // novelty: the series must not repeat a premise that an existing file already used
    const novelty = usedTitles.some((t) => t.toLowerCase() === slots.title.toLowerCase()) ? 0.25 : 0;
    const score = Math.round((0.3 * arch.hook + 0.25 * arch.mystery + 0.2 * motifFit + 0.15 * a.feasibility + 0.1 * vo - novelty) * 100) / 100;
    return { archetype: arch.id, title: slots.title, premise: slots.premise, hook: slots.hook, twist: slots.twist, ending: slots.ending, score, slots, breakdown };
  }).sort((x, y) => (y.score ?? 0) - (x.score ?? 0));
}

// ------------------------------------------------------------------ spec assembly

const TEMPLATE_FILE = path.join(import.meta.dirname, 'templates', 'station-anomaly.json');
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

export function buildSpec(opts: { id: string; archiveNumber: number; seed: number; analysis: TopicAnalysis; chosen: ScoredConcept; alternatives: ScoredConcept[] }): ProductionSpec {
  const { analysis: a, chosen: c } = opts;
  const s = c.slots;
  const raw = JSON.parse(fs.readFileSync(TEMPLATE_FILE, 'utf8'));
  const rand = prng(opts.seed);
  const month = Math.floor(rand() * 12);
  const day = 1 + Math.floor(rand() * 27);
  const dd = String(day).padStart(2, '0');
  const archive = String(opts.archiveNumber).padStart(3, '0');
  const stationName = `${s.station} Station`;
  const plateText = `${String(1 + Math.floor(rand() * 12)).padStart(2, '0')} / ${a.anomalyYear}`; // same plate in every shot

  raw.id = opts.id;
  raw.archiveNumber = opts.archiveNumber;
  raw.title = s.title;
  raw.topic = a.topic;
  raw.logline = `${c.premise} ${c.twist}`;
  raw.concept = { title: c.title, premise: c.premise, hook: c.hook, twist: c.twist, ending: c.ending, score: c.score };
  raw.alternatives = opts.alternatives.map((x) => ({ title: x.title, premise: x.premise, hook: x.hook, twist: x.twist, ending: x.ending, score: x.score }));
  raw.setting = {
    location: `${stationName}, ${s.region}`,
    era: `${cap(MONTHS[month].toLowerCase())} ${a.year}`,
    description: `A remote listening station abandoned in ${a.year - s.abandonedYears}. Institutional two-tone concrete labs, analog instruments, phosphor screens, expedition-orange modules on stilts.`,
  };
  raw.seed = opts.seed;
  raw.music.seed = (opts.seed % 97) + 1;

  const vo: Array<[string, string?]> = [
    [`In ${a.year}, a dead station received a signal.`, `In ${yearWords(a.year)}, a dead station received a signal.`],
    [`${stationName} had been abandoned for ${numberWord(s.abandonedYears)} years.`],
    [s.team],
    ['But the receivers were still running.'],
    [`Every cable led to one ${s.object}.`],
    [s.revelation],
    [s.plateLine, s.plateSpoken],
    [s.pattern],
    [s.climax],
    [s.aftermath],
    ['They left one message.'],
  ];
  raw.shots.forEach(
    (
      shot: {
        environment: { template: string; params?: Record<string, unknown> };
        narration: Array<{ text: string; spoken?: string; at: number }>;
        overlays?: Array<{ kind: string; text: string; sub?: string }>;
        props?: Array<{ asset: string; params?: Record<string, unknown> }>;
      },
      i: number,
    ) => {
      const [text, spoken] = vo[i] ?? [''];
      if (shot.narration[0]) {
        shot.narration[0].text = text;
        if (spoken) shot.narration[0].spoken = spoken;
        else delete shot.narration[0].spoken;
      }
      for (const o of shot.overlays ?? []) {
        if (o.kind === 'archive-header') o.sub = `FILE ${archive}`;
        if (o.kind === 'timestamp') o.text = `${dd} ${MONTHS[month]} ${a.year}  02:14`;
        if (o.kind === 'location-card') {
          o.text = stationName.toUpperCase();
          o.sub = `${s.region.toUpperCase()} · ABANDONED ${a.year - s.abandonedYears}`;
        }
        if (o.kind === 'file-stamp') o.text = `TELEPRINTER OUTPUT · RECOVERED ${String(Math.min(day + 1, 28)).padStart(2, '0')} ${MONTHS[month]} ${a.year}`;
        if (o.kind === 'end-card') o.text = `ARCHIVE ${archive} — ${s.title.toUpperCase()}`;
      }
      if (shot.environment.template === 'lab-interior') shot.environment.params = { ...(shot.environment.params ?? {}), station: s.station, originYear: String(a.anomalyYear) };
      for (const p of shot.props ?? []) {
        if (p.asset === 'teleprinter-note') p.params = { ...(p.params ?? {}), text: s.message, station: s.station, date: `${dd}.${String(month + 1).padStart(2, '0')}.${a.year}` };
        if (p.asset === 'unit7') p.params = { ...(p.params ?? {}), assembled: plateText };
      }
    },
  );
  return parseProductionSpec(raw);
}

function numberWord(n: number) {
  return ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen'][n] ?? String(n);
}

// ------------------------------------------------------------------ model adapter (not connected)

/**
 * Optional LLM refinement hook. No implementation ships: connecting a paid
 * model requires the operator's explicit approval (see CLAUDE.md). Inside a
 * Claude Code session the `story-architect` skill plays this role instead —
 * it edits project.json directly and re-runs `fae validate`.
 */
export interface StoryModel {
  refine(draft: ProductionSpec, analysis: TopicAnalysis): Promise<ProductionSpec>;
}

// ------------------------------------------------------------------ entry point

export function generateProject(opts: { id: string; topic: string; archiveNumber?: number; seed?: number; usedTitles?: string[] }) {
  const seed = opts.seed ?? hashString(opts.topic) % 100000;
  const analysis = analyzeTopic(opts.topic, seed);
  const concepts = generateConcepts(analysis, seed, opts.usedTitles);
  const [chosen, ...alternatives] = concepts;
  const spec = buildSpec({ id: opts.id, archiveNumber: opts.archiveNumber ?? 1, seed, analysis, chosen, alternatives });
  const md = [
    `# Concepts — ${opts.topic}`,
    '',
    `Year ${analysis.year} · anomaly year ${analysis.anomalyYear} · motifs: ${analysis.motifs.join(', ')} · library fit ${analysis.feasibility.toFixed(2)} · template ${analysis.template}`,
    ...analysis.notes.map((n) => `> ${n}`),
    '',
    ...concepts.map((c, i) =>
      [
        `## ${i === 0 ? '✔ ' : ''}${c.title} — score ${c.score}`,
        '',
        `- Premise: ${c.premise}`,
        `- Hook: ${c.hook}`,
        `- Twist: ${c.twist}`,
        `- Ending: ${c.ending}`,
        `- Breakdown: ${Object.entries(c.breakdown)
          .map(([k, v]) => `${k} ${v.toFixed(2)}`)
          .join(' · ')}`,
        '',
      ].join('\n'),
    ),
  ].join('\n');
  return { analysis, concepts, spec, conceptsMarkdown: md };
}
