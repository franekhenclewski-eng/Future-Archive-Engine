/**
 * Production policy — what a run is allowed to do, decided before any work is spent. Pure, unit-tested.
 *
 *  - Final quality needs an approved script for the exact spec (hash) and a production narration provider
 *    (config/series.json narration.finalProviders: Kokoro or recorded). Scratch voices are refused, even when
 *    asked for explicitly.
 *  - Draft, preview and high runs may use an unapproved script, to validate corrections. They are labelled unapproved
 *    and are always blocked from production readiness.
 *  - The narration provider changes only through an explicit override (`--narration flite`); nothing falls back
 *    silently.
 */
import type { SeriesConfig } from '../core/config.js';

export interface PolicyInput {
  quality: 'final' | 'high' | 'preview' | 'draft';
  scriptApproved: boolean;
  specProvider: string;
  override?: string;
  narration: SeriesConfig['narration'];
}

export interface PolicyDecision {
  allowed: boolean;
  /** why the run is refused (when allowed is false) */
  reason?: string;
  provider: string;
  override: boolean;
  warnings: string[];
}

export function decideRun(i: PolicyInput): PolicyDecision {
  const provider = i.override ?? i.specProvider;
  const override = i.override !== undefined && i.override !== i.specProvider;
  const warnings: string[] = [];
  const refuse = (reason: string): PolicyDecision => ({ allowed: false, reason, provider, override, warnings });
  if (i.quality === 'final') {
    if (!i.scriptApproved) return refuse('final quality needs the user to approve the script for the current spec (npm run fae -- approve <id> script)');
    if (!i.narration.finalProviders.includes(provider))
      return refuse(`narration provider "${provider}" is not allowed for final quality (allowed: ${i.narration.finalProviders.join(', ')}) — scratch voices are draft-only`);
  } else {
    if (!i.narration.draftProviders.includes(provider)) return refuse(`narration provider "${provider}" is not allowed for ${i.quality} runs (allowed: ${i.narration.draftProviders.join(', ')})`);
    if (!i.scriptApproved) warnings.push(`script is not approved — ${i.quality} run for validation only, labelled UNAPPROVED`);
  }
  if (override) warnings.push(`narration provider overridden: "${i.specProvider}" → "${provider}" for this run only`);
  return { allowed: true, provider, override, warnings };
}
