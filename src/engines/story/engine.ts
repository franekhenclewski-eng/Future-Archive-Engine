/**
 * Story Engine v2 — topic → world + narrative structure candidates → composed drafts → critique → best draft.
 *
 * 1. The topic picks a story world (worlds.ts lexicon) unless one is forced.
 * 2. The nine structures are ranked by topic cues and their priors (structures.ts).
 * 3. The best candidates are composed into full specs (composer.ts) and critiqued (critique.ts).
 * 4. Concept score = hook, mystery, payoff priors + topic fit + critique score − series repetition.
 *
 * Deterministic for (topic, seed). No model calls; an optional local LLM can refine narration afterwards
 * (llm.ts), always gated by the same validation.
 */
import { hashString } from '../../core/math.js';
import type { Concept, ProductionSpec } from '../../core/schema.js';
import { composeFilm, conceptFor, storyVars } from './composer.js';
import { critiqueSpec } from './critique.js';
import { rankStructures, STRUCTURES, type Structure } from './structures.js';
import { pickWorld, WORLDS, type World } from './worlds.js';
import { validateSpec } from './validate.js';

export interface StoryCandidate {
  structure: Structure;
  world: World;
  concept: Concept;
  spec: ProductionSpec;
  fit: number;
  critique: number;
  errors: number;
  score: number;
}

export interface StoryResult {
  spec: ProductionSpec;
  chosen: StoryCandidate;
  candidates: StoryCandidate[];
  world: { id: string; topicMatches: number; forced: boolean };
  conceptsMarkdown: string;
}

export function generateStory(opts: {
  id: string;
  topic: string;
  archiveNumber?: number;
  seed?: number;
  usedTitles?: string[];
  structure?: string;
  world?: string;
  candidates?: number;
  title?: string;
}): StoryResult {
  const seed = opts.seed ?? hashString(opts.topic) % 100000;
  if (opts.world && !WORLDS[opts.world]) throw new Error(`unknown world "${opts.world}" (${Object.keys(WORLDS).join(', ')})`);
  if (opts.structure && !STRUCTURES[opts.structure]) throw new Error(`unknown structure "${opts.structure}" (${Object.keys(STRUCTURES).join(', ')})`);
  const picked = opts.world ? { world: WORLDS[opts.world], score: 0 } : pickWorld(opts.topic);
  const ranked = rankStructures(opts.topic);
  const pool = opts.structure
    ? [ranked.find((r) => r.structure.id === opts.structure)!, ...ranked.filter((r) => r.structure.id !== opts.structure).slice(0, 2)]
    : ranked.slice(0, opts.candidates ?? 3);
  const used = (opts.usedTitles ?? []).map((t) => t.toLowerCase());

  const candidates: StoryCandidate[] = pool.map(({ structure, fit }, i) => {
    const s = seed + i * 101;
    const { spec, concept } = composeFilm({ id: opts.id, archiveNumber: opts.archiveNumber ?? 1, topic: opts.topic, structure, world: picked.world, seed: s, usedTitles: opts.usedTitles });
    const crit = critiqueSpec(spec);
    const errors = validateSpec(spec).filter((x) => x.severity === 'error').length;
    const repeat = used.includes(concept.title.toLowerCase()) ? 0.25 : 0;
    const p = structure.priors;
    const score = Math.round((0.25 * p.hook + 0.2 * p.mystery + 0.15 * p.payoff + 0.25 * fit + 0.15 * (crit.score / 100) - repeat - errors * 0.2) * 100) / 100;
    return { structure, world: picked.world, concept: { ...concept, score }, spec, fit, critique: crit.score, errors, score };
  });
  // a forced structure wins; otherwise the best score
  const sorted = opts.structure ? [...candidates] : [...candidates].sort((a, b) => b.score - a.score);
  let chosen = sorted[0];
  if (opts.title) {
    // the operator's title belongs to the chosen film only; alternatives keep their own
    const s = seed + pool.findIndex((p) => p.structure.id === chosen.structure.id) * 101;
    const re = composeFilm({
      id: opts.id,
      archiveNumber: opts.archiveNumber ?? 1,
      topic: opts.topic,
      structure: chosen.structure,
      world: picked.world,
      seed: s,
      usedTitles: opts.usedTitles,
      title: opts.title,
    });
    chosen = { ...chosen, spec: re.spec, concept: { ...re.concept, score: chosen.score } };
    sorted[0] = chosen;
  }
  const spec = { ...chosen.spec, concept: chosen.concept, alternatives: sorted.slice(1).map((c) => c.concept) };

  const md = [
    `# Concepts — ${opts.topic}`,
    '',
    `World: **${picked.world.name}** (${picked.world.id}${opts.world ? ', forced' : `, ${picked.score} topic match(es)`}) · locations: ${[picked.world.exterior, picked.world.main, picked.world.second].filter(Boolean).join(', ')}`,
    '',
    ...sorted.map((c, i) =>
      [
        `## ${i === 0 ? '✔ ' : ''}${c.concept.title} — ${c.structure.name} — score ${c.score}`,
        '',
        `- Structure: ${c.structure.summary}`,
        `- Premise: ${c.concept.premise}`,
        `- Hook: ${c.concept.hook}`,
        `- Twist: ${c.concept.twist}`,
        `- Ending (${c.structure.ending}): ${c.concept.ending}`,
        `- Scores: topic fit ${c.fit.toFixed(2)} · critique ${c.critique}/100 · validation errors ${c.errors}`,
        '',
      ].join('\n'),
    ),
  ].join('\n');
  return { spec: spec as ProductionSpec, chosen, candidates: sorted, world: { id: picked.world.id, topicMatches: picked.score, forced: !!opts.world }, conceptsMarkdown: md };
}

/** All structure × world concepts for a seed (used by `fae concepts` and the diversity test). */
export function conceptMatrix(seed: number) {
  return Object.values(STRUCTURES).flatMap((structure) =>
    Object.values(WORLDS).map((world) => ({ structure: structure.id, world: world.id, concept: conceptFor(structure, storyVars(structure, world, seed)) })),
  );
}
