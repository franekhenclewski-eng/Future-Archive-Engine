/**
 * Narrative structures — nine shapes a Future Archive short can take.
 *
 * A structure is an ordered list of *slots*. Each slot has:
 * - a narrative role (what the scene does for the story);
 * - a staging intent (what the camera and characters do; see composer.ts);
 * - a location class: exterior, main interior or second interior;
 * - a target tension (0..1);
 * - a duration;
 * - one or more narration line templates.
 *
 * Templates use world vocabulary slots ({site}, {team}, {thing} …, see composer.ts). The composer picks
 * the first variant that fits the shot's word budget.
 *
 * Role → schema beat is fixed (ROLE_BEAT), so every structure escalates in the order the validator expects.
 */
import type { Beat } from '../../core/schema.js';

export type Role = 'hook' | 'context' | 'inciting' | 'investigation' | 'evidence' | 'escalation' | 'revelation' | 'twist' | 'climax' | 'aftermath' | 'coda';
export type Intent = 'establish' | 'arrive' | 'survey' | 'instrument' | 'operate' | 'discover' | 'examine' | 'reaction' | 'evidence' | 'escalate' | 'climax' | 'aftermath' | 'artifact';
export type Where = 'exterior' | 'main' | 'second';
export type Ending = 'open' | 'sealed' | 'warning' | 'circular' | 'reveal' | 'unexplained' | 'erased' | 'uncanny';
export type ClimaxStyle = 'flash' | 'blackout' | 'cut';

export const ROLE_BEAT: Record<Role, Beat> = {
  hook: 'hook',
  context: 'setup',
  inciting: 'setup',
  investigation: 'development',
  evidence: 'development',
  escalation: 'escalation',
  revelation: 'escalation',
  twist: 'escalation',
  climax: 'climax',
  aftermath: 'resolution',
  coda: 'resolution',
};

/** Intents that need a console/instrument station (only interiors have one). */
export const CONSOLE_INTENTS: Intent[] = ['instrument', 'operate', 'evidence', 'artifact'];

export interface Slot {
  role: Role;
  intent: Intent;
  where: Where;
  tension: number;
  duration: number;
  lines: string[];
  /** Extra visual cue the line refers to (e.g. a light switching on by itself). */
  cue?: 'light-on';
}

export interface Structure {
  id: string;
  name: string;
  /** One sentence: what the shape is and why it works. */
  summary: string;
  ending: Ending;
  climax: ClimaxStyle;
  /** Procedural score cue (src/engines/audio/music.ts). */
  music: string;
  /** After the climax: the set left in disarray (dropped gear, emergency light) or found in perfect order. */
  aftermath?: 'disarray' | 'orderly';
  /** Title candidates (world vocabulary allowed). */
  titles: string[];
  /** Text on the recovered document (artifact shots). */
  messages: string[];
  /** Concept card templates. */
  concept: { premise: string; hook: string; twist: string; ending: string };
  /** Topic words that favour this structure. */
  cues: string[];
  /** Story-quality priors used to rank concepts (hook strength, mystery, payoff). */
  priors: { hook: number; mystery: number; payoff: number };
  slots: Slot[];
}

const s = (role: Role, intent: Intent, where: Where, tension: number, duration: number, ...lines: string[]): Slot => ({ role, intent, where, tension, duration, lines });

export const STRUCTURES: Record<string, Structure> = {
  'mysterious-discovery': {
    id: 'mysterious-discovery',
    music: 'archive-tension',
    name: 'Mysterious discovery',
    summary: 'A team finds an object that cannot exist; every clue makes it older and stranger until it wakes.',
    ending: 'open',
    climax: 'flash',
    titles: ['What Was Already There', 'No Record of Delivery', 'The Uninvited Object'],
    messages: ['LEAVE IT WHERE IT IS.', 'IT WAS HERE FIRST.', 'DO NOT OPEN IT AGAIN.'],
    concept: {
      premise: 'In {year} {teamLower} at {site} find {thing} that appears on no record.',
      hook: 'Something is in {room} that nobody delivered.',
      twist: 'It is older than the {siteNoun} itself.',
      ending: 'It wakes; the {siteNoun} is sealed and the file stays open.',
    },
    cues: ['found', 'discover', 'object', 'artifact', 'appears', 'buried', 'hidden', 'unknown'],
    priors: { hook: 0.8, mystery: 0.9, payoff: 0.75 },
    slots: [
      s('hook', 'discover', 'main', 0.45, 3.4, 'In {year}, they found what should not exist.', 'Nobody had ordered it. Nobody had built it.'),
      s('context', 'establish', 'exterior', 0.2, 4.0, '{Site} had been quiet for {n} years.'),
      s('inciting', 'arrive', 'main', 0.3, 4.2, '{Team} came to shut it down.', '{Team} came to close it for good.'),
      s('investigation', 'survey', 'main', 0.35, 3.8, 'Nothing in the logs explained the power draw.'),
      s('evidence', 'instrument', 'main', 0.45, 3.6, 'Every reading pointed to one place.'),
      s('revelation', 'examine', 'main', 0.6, 4.0, 'It was older than the {siteNoun} itself.'),
      s('escalation', 'escalate', 'main', 0.78, 4.0, 'Then, for the first time, it moved.'),
      s('climax', 'climax', 'main', 0.95, 3.4, 'And then it opened.', 'And then it was awake.'),
      s('aftermath', 'aftermath', 'main', 0.35, 4.2, 'Everything was sealed before dawn.'),
      s('coda', 'artifact', 'main', 0.25, 4.0, 'The last entry was never explained.'),
    ],
  },
  'experiment-out-of-control': {
    id: 'experiment-out-of-control',
    music: 'cold-glass',
    name: 'Experiment out of control',
    summary: 'A controlled test keeps going after it should stop; each attempt to end it makes it stronger.',
    ending: 'sealed',
    climax: 'flash',
    titles: ['Test Fourteen', 'Nine Seconds', 'The Run That Never Ended'],
    messages: ['TEST 14 - DO NOT RESTART.', 'IT IS STILL RUNNING.', 'DO NOT REOPEN THIS ROOM.'],
    concept: {
      premise: 'At {site}, a nine-second test on {thing} does not stop.',
      hook: 'A test that should last nine seconds is still running.',
      twist: 'It is no longer following the test.',
      ending: 'The room is sealed with the run still going.',
    },
    cues: ['experiment', 'test', 'trial', 'reactor', 'culture', 'run', 'prototype', 'control', 'containment'],
    priors: { hook: 0.85, mystery: 0.7, payoff: 0.8 },
    slots: [
      s('hook', 'instrument', 'main', 0.5, 3.2, 'Test fourteen should have lasted nine seconds.'),
      s('context', 'establish', 'exterior', 0.2, 3.8, '{Site}, {region}. {year}.'),
      s('inciting', 'operate', 'main', 0.35, 4.2, '{Team} started the run at {hour}.'),
      s('investigation', 'discover', 'main', 0.45, 4.0, 'At first, {thing} behaved exactly as predicted.'),
      s('evidence', 'evidence', 'main', 0.58, 3.6, 'Then the numbers kept climbing.'),
      s('escalation', 'escalate', 'main', 0.72, 4.0, 'They tried to stop it. Nothing responded.'),
      s('revelation', 'reaction', 'main', 0.82, 3.6, 'It was no longer obeying the protocol.'),
      s('climax', 'climax', 'main', 1.0, 3.6, 'At nine seconds, it should have stopped.'),
      s('aftermath', 'aftermath', 'main', 0.3, 4.2, 'The run never ended. The room was sealed.'),
      s('coda', 'artifact', 'main', 0.25, 3.8, 'Test fourteen is still running.'),
    ],
  },
  'unknown-signal': {
    id: 'unknown-signal',
    music: 'deep-pulse',
    name: 'Unknown signal',
    summary: 'A structured signal arrives from nowhere; it turns out to be a reply to a message that was never sent — until the end.',
    ending: 'warning',
    climax: 'flash',
    titles: ['The Unsent Reply', 'Channel Zero', 'A Reply in Advance'],
    messages: ['DO NOT ANSWER.', 'DO NOT SEND IT.', 'WE ALREADY DID.'],
    concept: {
      premise: 'In {year}, {room} at {site} receives a structured signal from an empty patch of sky.',
      hook: 'A dead channel starts transmitting.',
      twist: 'The signal is a reply to a message no one has sent.',
      ending: 'The console sends the question by itself; the operators are gone by morning.',
    },
    cues: ['signal', 'transmission', 'radio', 'message', 'reply', 'broadcast', 'frequency', 'channel', 'answer'],
    priors: { hook: 0.9, mystery: 0.85, payoff: 0.85 },
    slots: [
      s('hook', 'instrument', 'main', 0.5, 3.4, 'In {year}, {room} received a signal.', 'At {hour}, a dead channel started talking.'),
      s('context', 'establish', 'exterior', 0.2, 4.0, 'Nothing was transmitting toward {site}.', 'Nothing was pointed at {site}.'),
      s('inciting', 'operate', 'main', 0.35, 4.2, '{Team} traced it for six hours.'),
      s('investigation', 'survey', 'second', 0.42, 4.0, 'It came from no star and no satellite.'),
      s('evidence', 'evidence', 'main', 0.55, 3.6, 'The signal was structured. It repeated.'),
      s('twist', 'reaction', 'main', 0.68, 3.8, "It wasn't noise. It was a reply."),
      s('revelation', 'escalate', 'main', 0.8, 4.0, 'A reply to a message no one had sent.'),
      s('climax', 'climax', 'main', 1.0, 3.4, 'Then the console sent the question.'),
      s('aftermath', 'aftermath', 'main', 0.35, 4.0, 'By morning, {room} was empty.'),
      s('coda', 'artifact', 'main', 0.25, 4.0, 'Only one line had been printed.'),
    ],
  },
  'discovery-with-consequences': {
    id: 'discovery-with-consequences',
    music: 'cold-glass',
    name: 'Discovery with consequences',
    summary: 'Cold open on the sealed room, then the survey that caused it; the film ends where it began.',
    ending: 'circular',
    climax: 'flash',
    titles: ['The First Measurement', 'Sealed Since {year}', 'Consequence'],
    messages: ['DO NOT MEASURE IT.', 'IT CHANGES WHEN YOU LOOK.', 'NO SECOND SURVEY.'],
    concept: {
      premise: 'A routine survey at {site} measures {thing} — and the measurement measures back.',
      hook: 'A room that has been sealed since {year}.',
      twist: 'The measurement took something back.',
      ending: 'We return to the sealed room: this is how it was found.',
    },
    cues: ['survey', 'measure', 'consequence', 'sealed', 'quarantine', 'cost', 'mistake', 'after'],
    priors: { hook: 0.8, mystery: 0.8, payoff: 0.85 },
    slots: [
      s('hook', 'aftermath', 'main', 0.55, 3.4, 'This room has been sealed since {year}.'),
      s('context', 'establish', 'exterior', 0.2, 4.0, 'It began with a routine survey.'),
      s('inciting', 'arrive', 'main', 0.3, 4.0, '{Team} went in to check {instrument}.'),
      s('investigation', 'discover', 'main', 0.42, 4.0, 'They found {thing} in the dark.'),
      s('evidence', 'examine', 'main', 0.52, 3.8, 'It was warm, as if expecting them.'),
      s('escalation', 'operate', 'main', 0.65, 4.0, 'They took the first measurement.'),
      s('twist', 'evidence', 'main', 0.8, 3.6, 'The measurement took something back.'),
      s('climax', 'climax', 'main', 1.0, 3.4, 'Everything after that was recorded remotely.'),
      s('aftermath', 'aftermath', 'main', 0.3, 4.0, 'This is how the room was found.'),
      s('coda', 'artifact', 'main', 0.25, 4.0, 'Their last note was a warning.'),
    ],
  },
  'documentary-investigation': {
    id: 'documentary-investigation',
    music: 'archive-tension',
    name: 'Documentary investigation',
    summary: 'The film opens on the recovered document and reconstructs what the official report left out.',
    ending: 'reveal',
    climax: 'cut',
    titles: ['The Missing Hour', 'Withheld', 'Official Cause'],
    messages: ['OFFICIAL CAUSE: POWER FAILURE.', 'RECORDINGS WITHHELD.', 'DO NOT FILE THIS REPORT.'],
    concept: {
      premise: 'A page recovered from {site} contradicts the official report of {year}.',
      hook: 'A single recovered page.',
      twist: 'The instruments recorded what the report left out.',
      ending: 'The recording ends; the report is signed the next morning.',
    },
    cues: ['report', 'investigation', 'cover', 'official', 'record', 'evidence', 'document', 'witness', 'archive'],
    priors: { hook: 0.75, mystery: 0.85, payoff: 0.7 },
    slots: [
      s('hook', 'artifact', 'main', 0.45, 3.4, 'This page was found in {year}.'),
      s('context', 'establish', 'exterior', 0.2, 4.0, 'It came from {site}, {region}.', 'It came from {site}.'),
      s('investigation', 'survey', 'main', 0.3, 4.0, 'The official report blamed a power failure.'),
      s('evidence', 'instrument', 'main', 0.4, 3.6, 'But the instruments were still recording.'),
      s('evidence', 'operate', 'main', 0.5, 4.0, 'Those recordings were never released.'),
      s('revelation', 'discover', 'main', 0.62, 4.0, 'They show what was left out.'),
      s('twist', 'reaction', 'main', 0.75, 3.6, '{Team} saw it too.'),
      s('climax', 'climax', 'main', 0.95, 3.4, 'The recording ends here.'),
      s('aftermath', 'aftermath', 'main', 0.35, 4.0, 'A report was signed the next morning.'),
      s('coda', 'establish', 'exterior', 0.2, 4.0, '{Site} is still listed as decommissioned.'),
    ],
  },
  'inexplicable-phenomenon': {
    id: 'inexplicable-phenomenon',
    music: 'deep-pulse',
    name: 'Inexplicable phenomenon',
    summary: 'Everyone sees it, no instrument can explain it, and it ends as suddenly as it began.',
    ending: 'unexplained',
    climax: 'flash',
    titles: ['No Shadow', 'Witnessed', 'The Quiet Light'],
    messages: [],
    concept: {
      premise: 'Everyone at {site} sees the same impossible light; no instrument records it.',
      hook: 'Every witness saw the same thing at the same time.',
      twist: 'It cast no shadow and made no sound.',
      ending: 'It vanishes everywhere at once and has never been explained.',
    },
    cues: ['light', 'glow', 'sky', 'phenomenon', 'strange', 'appeared', 'witness', 'sighting', 'aurora', 'column'],
    priors: { hook: 0.85, mystery: 0.9, payoff: 0.6 },
    slots: [
      s('hook', 'discover', 'exterior', 0.55, 3.4, 'At {hour}, every witness saw the same thing.', 'Every witness saw the same thing.'),
      s('context', 'establish', 'exterior', 0.25, 4.0, '{Site} had never logged an incident.'),
      s('inciting', 'reaction', 'main', 0.4, 3.8, 'The first to notice was the {leadRole}.'),
      s('investigation', 'instrument', 'main', 0.45, 3.6, '{Instrument} showed nothing at all.'),
      s('evidence', 'survey', 'second', 0.55, 4.0, 'Yet everyone on site could see it.'),
      s('escalation', 'escalate', 'main', 0.7, 4.0, 'It grew brighter every minute.'),
      s('revelation', 'examine', 'main', 0.8, 3.8, 'It cast no shadow and made no sound.'),
      s('climax', 'climax', 'exterior', 1.0, 3.4, 'Then, all at once, it was gone.'),
      s('aftermath', 'aftermath', 'main', 0.3, 4.2, 'No instrument recorded that it had ended.'),
      s('coda', 'establish', 'exterior', 0.2, 4.0, 'It has never been explained.'),
    ],
  },
  'unexpected-technology': {
    id: 'unexpected-technology',
    music: 'cold-glass',
    name: 'Technology with an unexpected effect',
    summary: 'A new system works exactly as designed — and does something else as well.',
    ending: 'warning',
    climax: 'flash',
    titles: ['Works as Designed', 'The Side Effect', 'A Successful Test'],
    messages: ['WORKS AS DESIGNED.', 'DO NOT IMPROVE IT.', 'NEVER RUN IT AT NIGHT.'],
    concept: {
      premise: 'A new system at {site} works perfectly, and {thing} starts responding to it.',
      hook: 'The test was a complete success.',
      twist: 'Every correction made the effect stronger.',
      ending: 'They switch it off and it stays on; it is never switched on again.',
    },
    cues: ['technology', 'system', 'new', 'upgrade', 'ai', 'computer', 'network', 'machine', 'invention', 'grid', 'device'],
    priors: { hook: 0.75, mystery: 0.75, payoff: 0.8 },
    slots: [
      s('hook', 'operate', 'main', 0.4, 3.4, 'The test was a complete success.'),
      s('context', 'establish', 'exterior', 0.2, 4.0, '{Site} was built to {purpose}.'),
      s('inciting', 'instrument', 'main', 0.35, 4.0, 'The new system came online at {hour}.'),
      s('investigation', 'survey', 'main', 0.45, 4.0, 'It did exactly what it was designed to do.'),
      s('evidence', 'evidence', 'main', 0.55, 3.6, 'And something else, too.'),
      s('twist', 'examine', 'main', 0.68, 4.0, '{Thing} had started to respond to it.'),
      s('escalation', 'escalate', 'main', 0.82, 3.8, 'Every correction made it stronger.'),
      s('climax', 'climax', 'main', 1.0, 3.4, 'They switched it off. It stayed on.'),
      s('aftermath', 'aftermath', 'main', 0.35, 4.0, 'The system was never switched on again.'),
      s('coda', 'artifact', 'main', 0.25, 4.0, 'The design file carries one annotation.'),
    ],
  },
  'alternate-history': {
    id: 'alternate-history',
    music: 'deep-pulse',
    name: 'Alternate future history',
    summary: 'Logs from a shift history does not record describe a future that partly came true.',
    ending: 'erased',
    climax: 'cut',
    titles: ['The Logs of {year}', 'A Future That Never Came', 'Officially Nothing'],
    messages: ['{future}: IT BEGINS HERE.', 'REMEMBER {year}.', 'THIS TIMELINE IS CLOSED.'],
    concept: {
      premise: 'Logs from {site} in {year} describe events that have not happened yet.',
      hook: 'History records nothing here.',
      twist: 'Some of the logged events have since come true; the last is dated {future}.',
      ending: 'Officially nothing happened; one page survived.',
    },
    cues: ['history', 'alternate', 'timeline', 'future', 'past', 'prediction', 'log', 'never happened', 'erased', 'years'],
    priors: { hook: 0.75, mystery: 0.85, payoff: 0.8 },
    slots: [
      s('hook', 'establish', 'exterior', 0.45, 3.4, 'History records nothing here in {year}.'),
      s('context', 'survey', 'main', 0.25, 4.0, 'This archive records something else.'),
      s('inciting', 'arrive', 'main', 0.35, 4.0, '{Team} reported for duty at {hour}.'),
      s('investigation', 'operate', 'main', 0.45, 4.0, 'Their logs describe a future that never came.'),
      s('evidence', 'instrument', 'main', 0.55, 3.6, 'Dates. Names. Events no one remembers.'),
      s('revelation', 'evidence', 'main', 0.65, 3.8, 'Some of them have since come true.'),
      s('twist', 'reaction', 'main', 0.78, 3.6, 'The last entry is dated {future}.'),
      s('climax', 'climax', 'main', 0.95, 3.4, 'That is where the logs end.'),
      s('aftermath', 'aftermath', 'main', 0.3, 4.2, 'Officially, nothing happened at {site}.', 'Officially, nothing happened here.'),
      s('coda', 'artifact', 'main', 0.25, 3.8, 'One page was not destroyed.'),
    ],
  },
  'ordinary-disturbing': {
    id: 'ordinary-disturbing',
    music: 'quiet-hours',
    name: 'Ordinary event, disturbing ending',
    summary: 'A routine night shift where nothing happens — until one small detail does not add up.',
    ending: 'uncanny',
    climax: 'blackout',
    aftermath: 'orderly',
    titles: ['Routine Shift', 'Three Signatures', 'Nothing Ever Happened Here'],
    messages: ['NIGHT LOG - 3 SIGNED IN', 'SIGNED IN: 3', 'SEE YOU TOMORROW.'],
    concept: {
      premise: '{Team} work an uneventful night shift at {site}.',
      hook: 'It was a routine night shift.',
      twist: 'A light comes on by itself; nobody else is in the building.',
      ending: 'The sign-in sheet lists three names.',
    },
    cues: ['routine', 'ordinary', 'normal', 'shift', 'night', 'quiet', 'nothing', 'everyday', 'daily', 'empty'],
    priors: { hook: 0.65, mystery: 0.8, payoff: 0.9 },
    slots: [
      s('hook', 'arrive', 'main', 0.3, 3.4, 'It was a routine night shift.'),
      s('context', 'establish', 'exterior', 0.15, 4.0, '{Site}. Nothing ever happened here.'),
      s('inciting', 'operate', 'main', 0.2, 4.2, '{Team} signed in at {hour}.'),
      s('investigation', 'instrument', 'main', 0.25, 3.8, 'Every system reported normal.'),
      s('evidence', 'survey', 'main', 0.3, 4.0, 'The checks were done. The coffee went cold.'),
      { ...s('escalation', 'evidence', 'main', 0.45, 3.6, 'Then one light came on by itself.'), cue: 'light-on' },
      s('revelation', 'reaction', 'main', 0.6, 3.6, 'Nobody else was in the building.'),
      s('climax', 'climax', 'main', 0.9, 3.4, 'Then the lights went out.'),
      s('aftermath', 'aftermath', 'main', 0.3, 4.0, 'The morning crew found the room in order.'),
      s('coda', 'artifact', 'main', 0.3, 4.0, 'The sign-in sheet listed three names.'),
    ],
  },
};

/** Rank structures for a topic: cue matches plus priors (deterministic). */
export function rankStructures(topic: string): Array<{ structure: Structure; fit: number }> {
  const t = topic.toLowerCase();
  return Object.values(STRUCTURES)
    .map((structure) => {
      const hits = structure.cues.filter((c) => t.includes(c)).length;
      const fit = Math.min(1, hits / 2);
      return { structure, fit };
    })
    .sort((a, b) => b.fit - a.fit || score(b.structure) - score(a.structure));
}

export function score(st: Structure) {
  return 0.4 * st.priors.hook + 0.35 * st.priors.mystery + 0.25 * st.priors.payoff;
}
