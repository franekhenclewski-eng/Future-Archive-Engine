/**
 * Optional narration refinement with a *local* language model.
 *
 * Policy (CLAUDE.md):
 * - no paid APIs and no API keys;
 * - a Claude Pro subscription does not include API access, so nothing here calls Anthropic or any other hosted model.
 *
 * The adapter therefore only talks to an OpenAI-compatible HTTP server running on this machine, e.g.
 * - llama.cpp `llama-server -m <model>.gguf --port 8080`
 * - Ollama `ollama serve` (http://127.0.0.1:11434/v1)
 * - LM Studio
 * The server is chosen by the operator with FAE_LLM_URL (and optionally FAE_LLM_MODEL). Any URL whose host is not
 * loopback is refused.
 *
 * The model only proposes rewordings of narration lines. A proposal is accepted only when:
 * - it fits the shot's word budget;
 * - it introduces no new numbers or years (dates stay consistent with props and overlays);
 * - it does not duplicate another line;
 * - the critique score of the whole film does not drop.
 * Otherwise the rule-based line stays. Nothing is applied silently: every proposal is reported.
 */
import type { ProductionSpec } from '../../core/schema.js';
import { pacing } from '../../core/style.js';
import { speakable } from './composer.js';
import { critiqueSpec } from './critique.js';
import { countWords } from './text.js';

export interface StoryModel {
  name: string;
  /** Return one rewritten line (plain text) or null. */
  complete(system: string, user: string): Promise<string | null>;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function isLocalUrl(url: string): boolean {
  try {
    return LOOPBACK.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** OpenAI-compatible chat completion against a loopback server. Throws on a non-local URL. */
export function localModel(url: string, model = 'local'): StoryModel {
  if (!isLocalUrl(url)) throw new Error(`refusing non-local LLM endpoint ${url}: only a model running on this machine may be used (no paid or hosted APIs)`);
  const endpoint = url.replace(/\/$/, '') + '/chat/completions';
  return {
    name: `${model} @ ${new URL(url).host}`,
    async complete(system, user) {
      const res = await fetch(endpoint, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          temperature: 0.7,
          max_tokens: 60,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        }),
        signal: AbortSignal.timeout(60_000),
      });
      if (res.status >= 300 && res.status < 400) throw new Error(`local LLM refused redirect ${res.status}`);
      if (!res.ok) throw new Error(`local LLM ${res.status}`);
      const j = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const text = j.choices?.[0]?.message?.content?.trim();
      return text
        ? text
            .split('\n')[0]
            .replace(/^["'“]|["'”]$/g, '')
            .trim()
        : null;
    },
  };
}

export function modelFromEnv(env = process.env): StoryModel | null {
  return env.FAE_LLM_URL ? localModel(env.FAE_LLM_URL, env.FAE_LLM_MODEL) : null;
}

export interface Proposal {
  shot: string;
  before: string;
  after: string | null;
  accepted: boolean;
  reason: string;
}

const SYSTEM =
  'You edit narration for a 40-second vertical documentary about fictional archive files. ' +
  'Rewrite the given line so it is tighter and more evocative, in plain documentary English, same meaning, same facts. ' +
  'Never add numbers, dates, names or new events. Answer with the line only.';

export async function refineNarration(spec: ProductionSpec, model: StoryModel): Promise<{ spec: ProductionSpec; proposals: Proposal[] }> {
  let current: ProductionSpec = structuredClone(spec);
  const proposals: Proposal[] = [];
  const digits = (s: string) => new Set(s.match(/\d+/g) ?? []);
  for (let i = 0; i < current.shots.length; i++) {
    const shot = current.shots[i];
    if (!shot.narration.length) continue;
    const line = shot.narration[0];
    const budget = Math.floor((shot.duration - line.at) * pacing.wordsPerSecond);
    const context = current.shots.map((s, k) => `${k === i ? '>>' : '  '} ${s.narration[0]?.text ?? ''}`).join('\n');
    let after: string | null = null;
    try {
      after = await model.complete(SYSTEM, `Film so far (the line to rewrite is marked >>):\n${context}\n\nRewrite in at most ${budget} words:\n${line.text}`);
    } catch (e) {
      proposals.push({ shot: shot.id, before: line.text, after: null, accepted: false, reason: `model error: ${(e as Error).message}` });
      continue;
    }
    const reject = (reason: string) => proposals.push({ shot: shot.id, before: line.text, after, accepted: false, reason });
    if (!after) {
      reject('empty answer');
      continue;
    }
    const spoken = speakable(after);
    if (countWords(spoken) > budget) {
      reject(`over budget (${countWords(spoken)} > ${budget} words)`);
      continue;
    }
    const before = digits(line.text);
    if ([...digits(after)].some((d) => !before.has(d))) {
      reject('introduces numbers/dates not in the original');
      continue;
    }
    if (current.shots.some((s, k) => k !== i && s.narration.some((n) => n.text.toLowerCase() === after!.toLowerCase()))) {
      reject('duplicates another line');
      continue;
    }
    const trial: ProductionSpec = structuredClone(current);
    trial.shots[i].narration[0] = { ...line, text: after, ...(spoken !== after ? { spoken } : { spoken: undefined }) };
    if (trial.shots[i].narration[0].spoken === undefined) delete trial.shots[i].narration[0].spoken;
    if (critiqueSpec(trial).score < critiqueSpec(current).score) {
      reject('lowers the critique score');
      continue;
    }
    current = trial;
    proposals.push({ shot: shot.id, before: line.text, after, accepted: true, reason: 'fits budget, no new facts, critique not worse' });
  }
  return { spec: current, proposals };
}
