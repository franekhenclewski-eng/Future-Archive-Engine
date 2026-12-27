import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * CI rules for a public repository (docs/security/PUBLIC_REPOSITORY_SECURITY.md), checked on every workflow under
 * .github/workflows and on .github/dependabot.yml. Line-based on purpose (no YAML dependency): it reads mappings and
 * sequences by indentation, which is all the workflow files use; a `uses:` or `run:` key in any other layout (a
 * sequence not indented under `steps:`, a flow mapping) is reported, so it cannot pass the rules below unseen.
 *
 * - every `uses:` is pinned to a full commit SHA (or is a local action), and in the repository's workflows each pin's
 *   comment has the form of one exact release, `# vX.Y.Z`, so Dependabot updates the comment with the pin;
 * - every actions/checkout step has `persist-credentials: false`;
 * - the top-level token is exactly `contents: read`, and no permission anywhere grants `write`;
 * - only trusted triggers (no pull_request_target, workflow_run or issue_comment, which run with the base
 *   repository's token on outside input);
 * - no `${{ … }}` expression inside a `run:` script reads `inputs`, `github.event`, `github.head_ref` or `env`, by
 *   property, by index or as a whole (`toJSON(github.event)`), nor the whole `github` context (GitHub substitutes
 *   expressions into the script text before the shell runs, comments included; values reach a script only as
 *   environment variables set in `env:`). Only `run:` scripts are parsed as scripts: a `path: |` block is not one;
 * - outside `env:` values, `if:` conditions and `concurrency:`, `inputs.<name>` is used only after a step of the same
 *   job has validated it, as ci.yml does today: `env: VAR: ${{ inputs.<name> }}` and
 *   `[[ "$VAR" =~ ^[…]…$ ]] || … exit 1` with an anchored pattern of `[a-z0-9-]` classes, in a step without `if:` or
 *   `continue-on-error`, and the using step does not run after a failure (`always()`, `failure()`, `cancelled()`);
 *   `inputs` as a whole, `github.event` and `github.head_ref` are not used there at all (`github.event_name` is
 *   trusted and allowed);
 * - ci.yml: the jobs static-and-unit, unit-heavy, integration-render and secret-scan exist, draft-film runs only on a
 *   manual dispatch; static-and-unit runs the quick test tier and unit-heavy the heavy one, each once and as npm
 *   scripts, and integration-render waits for both; static-and-unit and unit-heavy, which do not wait for another
 *   job, run the dependency gate (`node scripts/deps-report.mjs --check`, never through
 *   `npm run`, which applies the project .npmrc) before `npm ci`, and static-and-unit after it the advisory audit and the registry
 *   signature gate (`node scripts/audit-signatures.mjs`; no workflow runs `npm audit signatures` outside it, or fetches
 *   a package to run with `npx --yes` or installs one globally), and the gitleaks pin equals config/resources.json;
 * - ci.yml integration-render: every Chromium-gated test file runs once, after the Chromium and flite checks;
 *   pipeline-run, render-stage-parity and continuity-runtime each in a vitest run of its own, the other files
 *   together at most two at a time (`--maxWorkers`); every run is made (`|| rc=1`), the skip check reads every run's
 *   JSON report and the step fails at the end (`exit "$rc"`); the job's limit is at least 90 minutes
 *   (docs/TESTING.md); the skip check, run with node as the step writes it on reports in a temporary folder, prints
 *   every report and fails on a skipped or todo test, or no passed test, in any of them, the first included;
 * - an artifact of a public repository can be downloaded by any signed-in GitHub user, so an upload names reports, logs
 *   and stills as files (`.json`, `.jsonl`, `.md`, `.png`); anything else (a film, a package, a directory) is uploaded
 *   only under exactly `if: github.event.repository.private`;
 * - Dependabot updates npm and the action pins, each grouped.
 */

type Range = [number, number]; // [from, to) line indices
interface Entry {
  key: string;
  value: string;
  line: number;
  children: Range;
}
interface Step {
  line: number;
  entries: Entry[];
  script: { line: number; text: string }[];
}
interface Job {
  id: string;
  line: number;
  range: Range;
  entries: Entry[];
  steps: Step[];
}
type Ctx = 'run' | 'env' | 'if' | 'concurrency' | 'with' | 'other';
interface Workflow {
  file: string;
  L: string[];
  top: Entry[];
  jobs: Job[];
  ctx: Ctx[];
}

const indentOf = (s: string): number => s.length - s.trimStart().length;
const skip = (s: string): boolean => s.trim() === '' || s.trimStart().startsWith('#');
const BLOCK = /^[|>][+-]?\d*$/;

/** a YAML line without its comment (a `#` outside quotes, at the start or after white space) */
function stripComment(s: string): string {
  let q: string | undefined;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === q) q = undefined;
    } else if (c === "'" || c === '"') q = c;
    else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i).trimEnd();
  }
  return s.trimEnd();
}

const firstIndent = (L: string[], [from, to]: Range): number => {
  for (let i = from; i < to; i++) if (!skip(L[i])) return indentOf(L[i]);
  return -1;
};

/** `key: value` entries at column `col` in [from, to); an entry's children run to the next line at `col` or less */
function entries(L: string[], [from, to]: Range, col: number): Entry[] {
  const out: Entry[] = [];
  for (let i = from; i < to; i++) {
    if (skip(L[i]) || indentOf(L[i]) !== col) continue;
    const m = /^([A-Za-z0-9_][A-Za-z0-9_./-]*|'[^']*'|"[^"]*"):(?:\s+(.*))?$/.exec(stripComment(L[i].trim()));
    if (!m) continue;
    let j = i + 1;
    while (j < to && (skip(L[j]) || indentOf(L[j]) > col)) j++;
    out.push({ key: m[1].replace(/^['"]|['"]$/g, ''), value: (m[2] ?? '').trim(), line: i, children: [i + 1, j] });
    i = j - 1;
  }
  return out;
}

const childEntries = (L: string[], e: Entry | undefined): Entry[] => (e ? entries(L, e.children, firstIndent(L, e.children)) : []);

/** the items of a block sequence in [from, to), each read as a mapping (its `- ` counted as indentation) */
function items(L: string[], range: Range): { line: number; entries: Entry[] }[] {
  const col = firstIndent(L, range);
  const starts: number[] = [];
  for (let i = range[0]; i < range[1]; i++) if (!skip(L[i]) && indentOf(L[i]) === col && L[i].trimStart().startsWith('- ')) starts.push(i);
  return starts.map((s, k) => {
    const V = L.slice();
    V[s] = L[s].replace('- ', '  ');
    return { line: s, entries: entries(V, [s, k + 1 < starts.length ? starts[k + 1] : range[1]], col + 2) };
  });
}

function parseWorkflow(file: string, text: string): Workflow {
  const L = text.split('\n');
  const ctx: Ctx[] = L.map(() => 'other');
  const mark = (e: Entry | undefined, c: Ctx, withLine = false): void => {
    if (!e) return;
    if (withLine) ctx[e.line] = c;
    for (let i = e.children[0]; i < e.children[1]; i++) ctx[i] = c;
  };
  const top = entries(L, [0, L.length], 0);
  mark(
    top.find((e) => e.key === 'env'),
    'env',
  );
  mark(
    top.find((e) => e.key === 'concurrency'),
    'concurrency',
    true,
  );
  const jobsEntry = top.find((e) => e.key === 'jobs');
  const jobs: Job[] = childEntries(L, jobsEntry).map((j) => {
    const je = childEntries(L, j);
    mark(
      je.find((e) => e.key === 'env'),
      'env',
    );
    mark(
      je.find((e) => e.key === 'if'),
      'if',
      true,
    );
    mark(
      je.find((e) => e.key === 'concurrency'),
      'concurrency',
      true,
    );
    const stepsEntry = je.find((e) => e.key === 'steps');
    const steps: Step[] = (stepsEntry ? items(L, stepsEntry.children) : []).map((s) => {
      const get = (k: string) => s.entries.find((e) => e.key === k);
      const run = get('run');
      mark(run, 'run', true);
      mark(get('env'), 'env');
      mark(get('if'), 'if', true);
      mark(get('with'), 'with');
      const script: Step['script'] = [];
      if (run && BLOCK.test(run.value)) for (let i = run.children[0]; i < run.children[1]; i++) script.push({ line: i, text: L[i].trim() });
      else if (run) script.push({ line: run.line, text: run.value });
      return { line: s.line, entries: s.entries, script };
    });
    return { id: j.key, line: j.line, range: [j.line, j.children[1]] as Range, entries: je, steps };
  });
  return { file, L, top, jobs, ctx };
}

const at = (w: Workflow, line: number): string => `${w.file}:${line + 1}`;
const stepGet = (s: Step, k: string): Entry | undefined => s.entries.find((e) => e.key === k);
const values = (w: Workflow, e: Entry | undefined): string[] => (!e ? [] : e.value ? [e.value] : childEntries(w.L, e).map((c) => `${c.key}: ${c.value}`));

// ---------------------------------------------------------------------------------------------------------------
// Rules; each returns `file:line: message` strings

const SHA_PIN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+@[0-9a-f]{40}$/;
const LOCAL_OR_DIGEST = /^(\.\/\S+|docker:\/\/\S+@sha256:[0-9a-f]{64})$/;

/** every `uses:` of the workflow, in file order: a job's reusable workflow and each step's action. Both pin rules read these */
function usesEntries(w: Workflow): Entry[] {
  return w.jobs.flatMap((j) => [j.entries.find((e) => e.key === 'uses'), ...j.steps.map((s) => stepGet(s, 'uses'))].filter((e): e is Entry => e !== undefined));
}

function pins(w: Workflow): string[] {
  return usesEntries(w)
    .filter((e) => !SHA_PIN.test(e.value) && !LOCAL_OR_DIGEST.test(e.value))
    .map((e) => `${at(w, e.line)}: action not pinned to a full commit SHA: ${e.value}`);
}

/**
 * every SHA pin carries a comment in the form of one exact release, `# vX.Y.Z`, as Dependabot writes it itself.
 * Dependabot rewrites a pin's comment only when the comment ends with the old version (dependabot-core,
 * github_actions version_commenter.rb), so `# v4 (v4.4.0)` stayed `# v4 (v4.4.0)` on a v7 pin. The form only: this
 * check does not compare the release with the SHA (that needs the network: `git ls-remote` against the tag)
 */
const PIN_COMMENT = /^# v\d+\.\d+\.\d+$/;

function pinComments(w: Workflow): string[] {
  const out: string[] = [];
  for (const e of usesEntries(w)) {
    if (!SHA_PIN.test(e.value)) continue;
    const line = w.L[e.line];
    const comment = line.slice(stripComment(line).length).trim();
    if (!PIN_COMMENT.test(comment)) out.push(`${at(w, e.line)}: pin comment is not one exact release (# vX.Y.Z): ${comment || '(none)'}`);
  }
  return out;
}

function checkoutCredentials(w: Workflow): string[] {
  const out: string[] = [];
  for (const j of w.jobs)
    for (const s of j.steps) {
      const uses = stepGet(s, 'uses');
      if (!uses || !uses.value.startsWith('actions/checkout@')) continue;
      const persist = childEntries(w.L, stepGet(s, 'with')).find((e) => e.key === 'persist-credentials');
      if (persist?.value !== 'false') out.push(`${at(w, s.line)}: actions/checkout without persist-credentials: false`);
    }
  return out;
}

function permissions(w: Workflow): string[] {
  const out: string[] = [];
  const topPerm = w.top.find((e) => e.key === 'permissions');
  const topValues = values(w, topPerm);
  if (topValues.length !== 1 || topValues[0] !== 'contents: read') out.push(`${w.file}: top-level permissions must be exactly 'contents: read' (found ${JSON.stringify(topValues)})`);
  const grants = (e: Entry | undefined) => {
    for (const v of values(w, e)) if (/write/.test(v)) out.push(`${at(w, e!.line)}: permission grants write: ${v}`);
  };
  grants(topPerm);
  for (const j of w.jobs) grants(j.entries.find((e) => e.key === 'permissions'));
  return out;
}

const TRUSTED_TRIGGERS = new Set(['push', 'pull_request', 'workflow_dispatch', 'schedule', 'merge_group']);

function triggers(w: Workflow): string[] {
  const on = w.top.find((e) => e.key === 'on' || e.key === 'true');
  if (!on) return [`${w.file}: no 'on:' triggers found`];
  const names = on.value
    ? on.value
        .replace(/^\[|\]$/g, '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : childEntries(w.L, on).map((e) => e.key);
  return names.filter((n) => !TRUSTED_TRIGGERS.has(n)).map((n) => `${at(w, on.line)}: trigger '${n}' is not allowed`);
}

/**
 * contexts that must never be substituted into a script (or, except inputs after validation, into an action input):
 * also as a whole or by index (`toJSON(github.event)`, `toJSON(github)`, `github['event']`, `toJSON(inputs)`);
 * `github.event_name` and the other `github.<property>` values are trusted. A context name starts after anything but a
 * word character, `.` or `-` (expressions have no subtraction, so `steps.setup-env.outputs.dir` is a step output)
 */
const UNTRUSTED_IN_RUN = /(^|[^\w.-])(inputs\b|env\b|github\.event\b|github\.head_ref\b|github\b(?!\s*\.))/;
const EVENT = /(^|[^\w.-])(github\.event\b|github\.head_ref\b|github\b(?!\s*\.))/;
const INPUT = /(^|[^\w.-])inputs\.([A-Za-z0-9_-]+)/g;
/** `inputs` other than `inputs.<name>`: the whole context or an index, which no validation of one input covers */
const INPUTS_WHOLE = /(^|[^\w.-])inputs\b(?!\.[A-Za-z0-9_-])/;
const SAFE_PATTERN = /^\^(\[[a-z0-9-]+\](\{\d+(,\d+)?\}|[?*+])?)+\$$/;
/** a step condition that runs the step after an earlier step failed (so after a failed validation too) */
const RUNS_AFTER_FAILURE = /\b(always|failure|cancelled)\s*\(/;

/** the step of job `j` whose lines include `line` */
const stepAt = (j: Job, line: number): Step | undefined => j.steps.filter((s) => s.line <= line).at(-1);

/**
 * input name → line of the step that validates it, per job. A step with an `if:` (it may be skipped) or with
 * `continue-on-error` (its failure does not stop the job) validates nothing.
 */
function validatedInputs(w: Workflow, j: Job): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of j.steps) {
    const coe = stepGet(s, 'continue-on-error');
    if (stepGet(s, 'if') || (coe && coe.value !== 'false')) continue;
    for (const v of childEntries(w.L, stepGet(s, 'env'))) {
      const m = /^["']?\$\{\{\s*inputs\.([A-Za-z0-9_-]+)\s*\}\}["']?$/.exec(v.value);
      if (!m) continue;
      const test = new RegExp(`\\[\\[\\s+"\\$${v.key}"\\s+=~\\s+(\\S+)\\s+\\]\\]\\s*\\|\\|.*\\bexit\\s+1\\b`);
      for (const { text } of s.script) {
        const t = test.exec(text);
        if (t && SAFE_PATTERN.test(t[1]) && !out.has(m[1])) out.set(m[1], s.line);
      }
    }
  }
  return out;
}

function expressions(w: Workflow): string[] {
  const out: string[] = [];
  const text = w.L.join('\n');
  const lineAt = (offset: number): number => text.slice(0, offset).split('\n').length - 1;
  for (const m of text.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
    const line = lineAt(m.index ?? 0);
    const expr = m[1].trim();
    const ctx = w.ctx[line];
    if (ctx === 'run') {
      if (UNTRUSTED_IN_RUN.test(expr)) out.push(`${at(w, line)}: \${{ ${expr} }} inside a run: script (pass it through env:)`);
      continue;
    }
    if (ctx === 'env' || ctx === 'if' || ctx === 'concurrency') continue;
    if (EVENT.test(expr)) out.push(`${at(w, line)}: \${{ ${expr} }} outside env:/if: (untrusted event data)`);
    const job = w.jobs.find((j) => line >= j.range[0] && line < j.range[1]);
    const valid = job ? validatedInputs(w, job) : new Map<string, number>();
    // a step that runs after a failure (always(), failure(), cancelled()) also runs after a failed validation
    const using = job && stepAt(job, line);
    const cond = using && stepGet(using, 'if');
    const afterFailure = !!cond && RUNS_AFTER_FAILURE.test([cond.value, ...w.L.slice(cond.children[0], cond.children[1])].join(' '));
    if (INPUTS_WHOLE.test(expr)) out.push(`${at(w, line)}: \${{ ${expr} }} uses inputs as a whole or by index outside env:/if:`);
    for (const [, , name] of expr.matchAll(INPUT)) {
      const by = valid.get(name);
      if (by === undefined || by >= line || afterFailure) out.push(`${at(w, line)}: inputs.${name} used outside env:/if: before a step validates it`);
    }
  }
  return out;
}

/**
 * every `uses:` and `run:` key outside a script body is one the rules above read (a step or a job's `uses:`): steps
 * written in a layout this parser does not read (a sequence not indented under `steps:`, a flow mapping) are
 * reported instead of passing every rule unseen
 */
/** a `uses:` / `run:` key with a value at the start of a line (after `- `) or in a flow mapping; not text in a `name:` */
const KEY_LINE = /^\s*(?:-\s+)*(?:uses|run):\s*\S|\{[^}]*\b(?:uses|run):\s*\S/;

function coverage(w: Workflow): string[] {
  const read = new Set<number>();
  const body = new Set<number>();
  for (const j of w.jobs) {
    const uses = j.entries.find((e) => e.key === 'uses');
    if (uses) read.add(uses.line);
    for (const s of j.steps)
      for (const e of [stepGet(s, 'uses'), stepGet(s, 'run')]) {
        if (!e) continue;
        read.add(e.line);
        if (e.key === 'run') for (let i = e.children[0]; i < e.children[1]; i++) body.add(i);
      }
  }
  const out: string[] = [];
  w.L.forEach((l, i) => {
    if (!body.has(i) && !read.has(i) && KEY_LINE.test(stripComment(l))) out.push(`${at(w, i)}: a uses:/run: key the checks cannot read (write steps as a block sequence indented under steps:)`);
  });
  return out;
}

/**
 * Uploads anyone may download: a path of an upload-artifact step that is not a report, a log or a still by its file name
 * (a film, a directory, a whole tree), unless the step runs only in a private repository. A path in `!` form only
 * excludes files.
 */
function publicUploads(w: Workflow): string[] {
  const out: string[] = [];
  for (const j of w.jobs)
    for (const s of j.steps) {
      if (!stepGet(s, 'uses')?.value.startsWith('actions/upload-artifact@') || stepGet(s, 'if')?.value === PRIVATE_ONLY) continue;
      const paths = uploadPaths(w, s);
      if (!paths.length) out.push(`${at(w, s.line)}: an upload without a path`);
      for (const p of paths) if (!p.startsWith('!') && !/\/[^/]+\.(json|jsonl|md|png)$/.test(p)) out.push(`${at(w, s.line)}: uploads ${p} from a repository that may be public`);
    }
  return out;
}

const RULES = { coverage, pins, checkoutCredentials, permissions, triggers, expressions, publicUploads };
const violations = (w: Workflow): string[] => Object.values(RULES).flatMap((r) => r(w));

/**
 * ci.yml: the step running the dependency gate with plain node (`node scripts/deps-report.mjs --check`) comes before the
 * one running `npm ci` in static-and-unit and in every other job that installs without waiting for a job that ran it, so no install
 * script runs from a lock that nothing has checked; and no step runs the gate through `npm run`: npm applies the project .npmrc
 * to `npm run`, whose script-shell or node-options would replace the gate or load code into it (docs/DEPENDENCIES.md)
 */
function depsBeforeInstall(w: Workflow): string[] {
  if (!w.jobs.some((j) => j.id === 'static-and-unit')) return [`${w.file}: no static-and-unit job`];
  const viaNpm = w.jobs.flatMap((j) => j.steps.filter((s) => s.script.some((l) => /\bnpm\s+run\b.*\bdeps:report\b/.test(l.text))));
  if (viaNpm.length > 0) return viaNpm.map((s) => `${at(w, s.line)}: runs the dependency gate through npm run, which applies the project .npmrc to it`);
  const index = (job: Job, re: RegExp) => job.steps.findIndex((s) => s.script.some((l) => re.test(l.text)));
  const gate = (job: Job) => index(job, /^\s*node\s+scripts\/deps-report\.mjs\s+--check\s*$/);
  /** a job that this one waits for, directly or through others, has run the gate */
  const waitsForGate = (job: Job, seen: string[] = []): boolean => {
    const needs = job.entries.find((e) => e.key === 'needs');
    const ids = needs
      ? [needs.value, ...w.L.slice(...needs.children)]
          .map((t) => t.replace(/#.*/, ''))
          .join(' ')
          .match(/[\w-]*\w/g)
      : null;
    return w.jobs.some((j) => ids?.includes(j.id) && !seen.includes(j.id) && (gate(j) >= 0 || waitsForGate(j, [...seen, job.id])));
  };
  return w.jobs.flatMap((job) => {
    const deps = gate(job),
      install = index(job, /\bnpm\s+ci\b/);
    if (job.id !== 'static-and-unit' && (install < 0 || waitsForGate(job))) return [];
    if (deps < 0) return [`${w.file}: ${job.id} does not run node scripts/deps-report.mjs --check`];
    if (install < 0) return [`${w.file}: ${job.id} does not run npm ci`];
    return deps < install ? [] : [`${at(w, job.steps[deps].line)}: node scripts/deps-report.mjs --check runs after npm ci`];
  });
}

/**
 * ci.yml runs every test file: static-and-unit the quick tier and unit-heavy the heavy one (tests/tiers.json; that the
 * two tiers together are every file is tests/verify.test.ts), each as the npm script, in one step that nothing makes
 * optional, and integration-render waits for both
 */
function unitTests(w: Workflow): string[] {
  const out: string[] = [];
  const runs = w.jobs.flatMap((j) => j.steps.flatMap((s) => s.script.filter((l) => /\bnpm\s+(?:run\s+)?test(?::\w+)?\b/.test(l.text)).map((l) => `${j.id}: ${l.text.trim()}`)));
  const want = ['static-and-unit: npm run test:quick', 'unit-heavy: npm run test:heavy'];
  if (runs.sort().join() !== want.join()) out.push(`${w.file}: runs the unit tests as [${runs.join(', ')}], not as [${want.join(', ')}]`);
  for (const id of ['static-and-unit', 'unit-heavy']) {
    const job = w.jobs.find((j) => j.id === id);
    for (const e of job?.entries ?? []) if (['if', 'needs', 'continue-on-error'].includes(e.key)) out.push(`${at(w, e.line)}: ${id} has \`${e.key}\``);
    for (const s of job?.steps ?? []) for (const e of s.entries) if (['if', 'continue-on-error'].includes(e.key)) out.push(`${at(w, e.line)}: a step of ${id} has \`${e.key}\``);
  }
  const needs = w.jobs.find((j) => j.id === 'integration-render')?.entries.find((e) => e.key === 'needs')?.value;
  if (needs !== '[static-and-unit, unit-heavy]') out.push(`${w.file}: integration-render needs ${needs ?? 'nothing'}, not [static-and-unit, unit-heavy]`);
  return out;
}

/**
 * ci.yml: static-and-unit runs, after `npm ci`, the advisory audit (`npm audit --omit=dev --audit-level=high`) and the
 * registry signature gate (`node scripts/audit-signatures.mjs`: `npm audit signatures`, and the checksum-pinned npm 11
 * only on the npm/cli#10300 symptom; docs/DEPENDENCIES.md). No workflow runs `npm audit signatures` outside that
 * script, and none runs a package fetched by `npx --yes` or installed globally: nothing unpinned runs in its place
 */
function auditGate(w: Workflow): string[] {
  const job = w.jobs.find((j) => j.id === 'static-and-unit');
  if (!job) return [`${w.file}: no static-and-unit job`];
  const out: string[] = [];
  const index = (re: RegExp) => job.steps.findIndex((s) => s.script.some((l) => re.test(l.text)));
  const install = index(/\bnpm\s+ci\b/);
  const gates: [string, number][] = [
    ['npm audit --omit=dev --audit-level=high', index(/^npm audit --omit=dev --audit-level=high$/)],
    ['node scripts/audit-signatures.mjs', index(/^node scripts\/audit-signatures\.mjs$/)],
  ];
  for (const [command, i] of gates) {
    if (i < 0) out.push(`${w.file}: static-and-unit does not run ${command}`);
    else if (install < 0 || i < install) out.push(`${at(w, job.steps[i].line)}: ${command} does not run after npm ci`);
  }
  for (const j of w.jobs)
    for (const s of j.steps)
      for (const l of s.script) {
        if (/\baudit\s+signatures\b/.test(l.text)) out.push(`${at(w, l.line)}: runs npm audit signatures outside scripts/audit-signatures.mjs`);
        if (/\bnpx\b.*\s(?:-y|--yes)\b/.test(l.text) || /\bnpm\s+(?:i|install|add)\b.*\s(?:-g|--global)\b/.test(l.text)) out.push(`${at(w, l.line)}: runs an unpinned package: ${l.text}`);
      }
  return out;
}

/** dependabot.yml: npm and github-actions updates exist and each has at least one group with patterns */
function dependabot(text: string): string[] {
  const L = text.split('\n');
  const updates = entries(L, [0, L.length], 0).find((e) => e.key === 'updates');
  const found = new Map<string, boolean>();
  for (const item of updates ? items(L, updates.children) : []) {
    const eco = item.entries.find((e) => e.key === 'package-ecosystem')?.value;
    if (!eco) continue;
    const groups = childEntries(
      L,
      item.entries.find((e) => e.key === 'groups'),
    );
    // patterns as a non-empty flow list (`['*']`) or a block sequence with at least one item; `[]` groups nothing
    const nonEmpty = (e: Entry): boolean => (e.value ? !/^\[\s*\]$/.test(e.value) : L.slice(e.children[0], e.children[1]).some((l) => l.trimStart().startsWith('- ')));
    found.set(eco, groups.length > 0 && groups.every((g) => childEntries(L, g).some((e) => e.key === 'patterns' && nonEmpty(e))));
  }
  const out: string[] = [];
  for (const eco of ['npm', 'github-actions']) {
    if (!found.has(eco)) out.push(`dependabot.yml: no '${eco}' updates`);
    else if (!found.get(eco)) out.push(`dependabot.yml: '${eco}' updates are not grouped`);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------

const DIR = '.github/workflows';
const workflows = readdirSync(DIR)
  .filter((f) => /\.ya?ml$/.test(f))
  .sort()
  .map((f) => parseWorkflow(`${DIR}/${f}`, readFileSync(`${DIR}/${f}`, 'utf8')));
const ci = workflows.find((w) => w.file === `${DIR}/ci.yml`)!;

describe('CI workflows (public repository rules)', () => {
  it('ci.yml is there and parses into jobs with steps', () => {
    expect(ci).toBeDefined();
    expect(ci.jobs.length).toBeGreaterThanOrEqual(4);
    for (const j of ci.jobs) expect(j.steps.length > 0 || j.entries.some((e) => e.key === 'uses'), j.id).toBe(true);
  });

  for (const [name, rule] of Object.entries(RULES))
    it(`rule ${name} holds for every workflow`, () => {
      expect(workflows.flatMap((w) => rule(w))).toEqual([]);
    });

  it('the rules see what they check (not vacuous): pins, checkouts, run scripts and input uses exist in ci.yml', () => {
    const steps = ci.jobs.flatMap((j) => j.steps);
    expect(steps.filter((s) => stepGet(s, 'uses')).length).toBeGreaterThanOrEqual(8);
    expect(steps.filter((s) => stepGet(s, 'uses')?.value.startsWith('actions/checkout@')).length).toBeGreaterThanOrEqual(3);
    expect(steps.filter((s) => s.script.length > 0).length).toBeGreaterThanOrEqual(15);
    const draft = ci.jobs.find((j) => j.id === 'draft-film')!;
    expect([...validatedInputs(ci, draft).keys()]).toEqual(['project']);
    expect(ci.ctx.filter((c) => c === 'with').length).toBeGreaterThan(0);
  });

  it('ci.yml: static-and-unit, unit-heavy, integration-render and secret-scan exist; draft-film runs only on a manual dispatch', () => {
    const ids = ci.jobs.map((j) => j.id);
    expect(ids).toEqual(expect.arrayContaining(['static-and-unit', 'unit-heavy', 'integration-render', 'secret-scan', 'draft-film']));
    const draft = ci.jobs.find((j) => j.id === 'draft-film')!;
    // a further condition may be added with &&, never an alternative trigger with ||
    const cond = draft.entries.find((e) => e.key === 'if')?.value ?? '';
    expect(cond).toMatch(/^(\$\{\{\s*)?github\.event_name == 'workflow_dispatch'/);
    expect(cond).not.toContain('||');
  });

  it('ci.yml: every job that installs without waiting for another checks the lockfile (node scripts/deps-report.mjs --check) before npm ci', () => {
    expect(depsBeforeInstall(ci)).toEqual([]);
  });

  it('ci.yml: the two unit jobs run every test file, once, and integration-render waits for both', () => {
    expect(unitTests(ci)).toEqual([]);
  });

  // load-macos.yml runs by hand only since 2026-12-27; the title is the one that the row of P24-4 in the ledger names
  it('ci.yml: no job needs a macOS or a Windows runner (a shortage would cancel the whole run); load-macos.yml and load-windows.yml follow the files they are about', () => {
    const runners = (w: (typeof workflows)[number]) => w.jobs.map((j) => j.entries.find((e) => e.key === 'runs-on')?.value ?? '');
    expect(runners(ci).length).toBeGreaterThanOrEqual(4);
    expect(runners(ci).filter((r) => !/^ubuntu-/.test(r))).toEqual([]);
    for (const [name, runner] of [
      ['load-macos', '${{ matrix.os }}'],
      ['load-windows', 'windows-latest'],
    ]) {
      const file = `${DIR}/${name}.yml`;
      const own = workflows.find((w) => w.file === file)!;
      expect(runners(own), file).toEqual([runner]);
      expect(own.jobs[0]!.entries.find((e) => e.key === 'if')?.value, file).toBe('${{ !github.event.repository.private }}');
      const text = readFileSync(file, 'utf8');
      const tests = [...text.matchAll(/npx vitest run (.+)/g)].flatMap((m) => m[1]!.split(' '));
      expect(tests, file).toContain('tests/machine-power-system.test.ts');
      const paths = text
        .match(/\n    paths:\n((?: {6}- .+\n)+)/)?.[1]!
        .split(/ {6}- |\n/)
        .filter(Boolean);
      const about = ['scripts/load.mjs', 'scripts/lib/machine-load.mjs', 'scripts/power.mjs', 'scripts/lib/machine-power.mjs', ...tests, file];
      expect(paths, file).toEqual(name === 'load-macos' ? undefined : about);
      if (name === 'load-macos') expect(text, file).toContain('\non:\n  workflow_dispatch:\n\n');
      // the dependency gate, then the packages, as in ci.yml
      expect(text, file).toMatch(/\n {8}run: node scripts\/deps-report\.mjs --check\n[^]*\n {6}- run: npm ci --ignore-scripts /);
      // both have to show what an ordinary account can do
      expect(text.replace(/(#| name: ).*$/gm, ''), file).not.toMatch(/\bsudo\b/);
    }
  });

  it('load-macos.yml asks for a Mac of either processor, and one without a runner does not stop the other', () => {
    const text = readFileSync(`${DIR}/load-macos.yml`, 'utf8');
    expect(text).toContain('\n    strategy:\n      fail-fast: false\n      matrix:\n        os: [macos-latest, macos-26-intel]\n');
  });

  it('load-macos.yml: the scripts that its steps give to `node -p` run as they are written, and say what the step asks', () => {
    const found = [...readFileSync(`${DIR}/load-macos.yml`, 'utf8').matchAll(/\$\(node -p '(.+)'\)$/gm)].map((m) => m[1]!);
    expect(found).toHaveLength(1);
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fae-ci-'));
    try {
      const task = (name: string, background: boolean, pid: number) => ({ name, share: { background }, sessions: [pid] });
      writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ tasks: [task('walk', false, 40), task('slow', true, 50)] }));
      const says = (wanted: string) => spawnSync('bash', ['-ec', `f() { node -p '${found[0]}'; }\nf "$1"`, 'step', wanted], { cwd: dir, encoding: 'utf8' });
      expect([says('true'), says('false')].map((r) => [r.status, r.stdout.trim(), r.stderr])).toEqual([
        [0, '50', ''],
        [0, 'false', ''],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a step that starts programs in the background waits for them, also when it fails: they would run on beside the next steps', () => {
    const scripts = workflows.flatMap((w) => w.jobs.flatMap((j) => j.steps.map((s) => ({ at: at(w, s.line), text: w.L.slice(s.line, j.steps.find((n) => n.line > s.line)?.line).join('\n') }))));
    const background = scripts.filter((s) => /[^&]&$/m.test(s.text));
    expect(background.length).toBeGreaterThan(0);
    expect(background.filter((s) => !/^ +trap (wait|'.+; wait') EXIT$/m.test(s.text)).map((s) => s.at)).toEqual([]);
  });

  it('load-macos.yml: the step about the background ends by itself, and with the right verdict, also when macOS refuses', () => {
    const macos = workflows.find((w) => w.file.endsWith('load-macos.yml'))!;
    const step = macos.jobs[0]!.steps.find((s) => stepGet(s, 'name')?.value.startsWith('The background can be taken'))!;
    const dir = mkdtempSync(path.join(os.tmpdir(), 'macos-step-'));
    try {
      // what the step finds on a Mac, but for node: an ordinary account, and a priority that follows the background
      const tools = {
        id: 'echo 501',
        sleep: ':',
        ps: 'if [ -e "$0.behind" ]; then echo " 4"; else echo " 31"; fi',
        taskpolicy: 'case "$SAYS $1" in "no "*) exit 1 ;; "yes -b") : > "${0%/*}/ps.behind" ;; "yes -B") rm "${0%/*}/ps.behind" ;; esac',
      };
      for (const [name, body] of Object.entries(tools)) writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      const script = path.join(dir, 'step.sh');
      writeFileSync(script, step.script.map((l) => `${l.text}\n`).join(''));
      const run = (says: string) => {
        const r = spawnSync('bash', ['-e', script], { encoding: 'utf8', timeout: 20_000, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, SAYS: says } });
        return [r.status === null ? 'did not end' : r.status === 0, r.stdout.trim()];
      };
      expect(run('yes')).toEqual([true, 'priority 31, in the background 4, taken out again 31']);
      // refused, and done without an effect
      expect(run('no')).toEqual([false, '']);
      expect(run('nothing happens')).toEqual([false, 'priority 31, in the background 31, taken out again 31']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ci.yml: static-and-unit runs the advisory audit and the registry signature gate (scripts/audit-signatures.mjs) after npm ci', () => {
    expect(auditGate(ci)).toEqual([]);
    expect(workflows.flatMap((w) => (w.file.endsWith('ci.yml') ? [] : auditGate(w).filter((p) => !p.includes('static-and-unit'))))).toEqual([]);
  });

  it('ci.yml: the gitleaks version and checksum equal the pin in config/resources.json, and the download is verified', () => {
    const resources = JSON.parse(readFileSync('config/resources.json', 'utf8')) as {
      resources: { id: string; version: string; files: { name: string; sha256: string }[] }[];
    };
    const g = resources.resources.find((r) => r.id === 'gitleaks')!;
    const version = g.version.split(' ')[0];
    const sha = g.files.find((f) => f.name === `gitleaks_${version}_linux_x64.tar.gz`)!.sha256;
    const job = ci.jobs.find((j) => j.id === 'secret-scan')!;
    const env = Object.fromEntries(
      childEntries(
        ci.L,
        job.entries.find((e) => e.key === 'env'),
      ).map((e) => [e.key, e.value]),
    );
    expect(env).toMatchObject({ GITLEAKS_VERSION: version, GITLEAKS_SHA256: sha });
    expect(job.steps.some((s) => s.script.some((l) => /sha256sum -c/.test(l.text)))).toBe(true);
  });

  it('dependabot keeps npm and the action pins current, each in a group', () => {
    expect(dependabot(readFileSync('.github/dependabot.yml', 'utf8'))).toEqual([]);
  });

  it('every SHA pin has a comment in the form of one exact release, which Dependabot keeps current (# vX.Y.Z)', () => {
    expect(workflows.flatMap((w) => pinComments(w))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Negative controls: inline workflows that break one rule each

const SHA = '0123456789abcdef0123456789abcdef01234567';
const CHECKOUT = [`      - uses: actions/checkout@${SHA} # v4`, '        with:', '          persist-credentials: false'];
const VALIDATE = [
  '      - name: Validate the project id',
  '        env:',
  '          PROJECT: ${{ inputs.project }}',
  '        run: |',
  '          [[ "$PROJECT" =~ ^[a-z0-9][a-z0-9-]{0,79}$ ]] || { echo "invalid project id"; exit 1; }',
];
const UPLOAD = [
  `      - uses: actions/upload-artifact@${SHA} # v4`,
  '        with:',
  '          name: draft-report-${{ inputs.project }}',
  '          path: |',
  '            output/${{ inputs.project }}/qc/report.json',
];
function wf(steps: string[], o: { on?: string[]; permissions?: string[]; job?: string[] } = {}): Workflow {
  const text = [
    'name: t',
    'on:',
    ...(o.on ?? ['  push:', '  workflow_dispatch:', '    inputs:', '      project:', '        default: x']),
    'permissions:',
    ...(o.permissions ?? ['  contents: read']),
    'jobs:',
    '  build:',
    '    runs-on: ubuntu-24.04',
    ...(o.job ?? []),
    '    steps:',
    ...steps,
  ].join('\n');
  return parseWorkflow('t.yml', text);
}
const failing = (w: Workflow): string[] => violations(w);

describe('CI workflow rules: negative controls', () => {
  it('a clean workflow passes (so each failure below is caused by its one change)', () => {
    expect(failing(wf([...CHECKOUT, '      - run: npm ci']))).toEqual([]);
  });

  it('an action pinned to a tag is reported', () => {
    expect(failing(wf(['      - uses: actions/checkout@v4', '        with:', '          persist-credentials: false']))).toEqual([
      expect.stringContaining('not pinned to a full commit SHA: actions/checkout@v4'),
    ]);
  });

  it('a checkout that keeps the token is reported', () => {
    expect(failing(wf([`      - uses: actions/checkout@${SHA}`]))).toEqual([expect.stringContaining('persist-credentials: false')]);
    expect(failing(wf([`      - uses: actions/checkout@${SHA}`, '        with:', '          persist-credentials: true']))).toEqual([expect.stringContaining('persist-credentials: false')]);
  });

  it('a write permission is reported, at the top level and in a job; a missing top-level block too', () => {
    expect(failing(wf(CHECKOUT, { permissions: ['  contents: write'] }))).toEqual([expect.stringContaining("exactly 'contents: read'"), expect.stringContaining('grants write: contents: write')]);
    expect(failing(wf(CHECKOUT, { job: ['    permissions:', '      pull-requests: write'] }))).toEqual([expect.stringContaining('grants write: pull-requests: write')]);
    expect(failing(wf(CHECKOUT, { permissions: ['  contents: read', '  actions: write'] }))).toEqual([
      expect.stringContaining("exactly 'contents: read'"),
      expect.stringContaining('grants write: actions: write'),
    ]);
    expect(failing(parseWorkflow('t.yml', ['on: push', 'jobs:', '  a:', '    steps:', ...CHECKOUT].join('\n')))).toEqual([expect.stringContaining("exactly 'contents: read'")]);
  });

  it('pull_request_target, workflow_run and issue_comment triggers are reported (block and inline forms)', () => {
    for (const t of ['pull_request_target', 'workflow_run', 'issue_comment'])
      expect(failing(wf(CHECKOUT, { on: ['  push:', `  ${t}:`] }))).toEqual([expect.stringContaining(`trigger '${t}' is not allowed`)]);
    const inline = parseWorkflow('t.yml', ['on: [push, pull_request_target]', 'permissions:', '  contents: read', 'jobs:', '  a:', '    steps:', ...CHECKOUT].join('\n'));
    expect(failing(inline)).toEqual([expect.stringContaining("trigger 'pull_request_target' is not allowed")]);
  });

  it('${{ inputs.* }} in a run: script is reported (inline, block, and in a shell comment)', () => {
    expect(failing(wf([...CHECKOUT, '      - run: echo "${{ inputs.project }}"']))).toEqual([expect.stringContaining('inside a run: script')]);
    expect(failing(wf([...CHECKOUT, '      - run: |', '          set -e', '          npm run -s fae -- produce "${{ inputs.project }}"']))).toEqual([expect.stringContaining('inside a run: script')]);
    expect(failing(wf([...CHECKOUT, '      - run: |', '          # ${{inputs.project}}', '          true']))).toEqual([expect.stringContaining('inside a run: script')]);
    // even after validation: a validated value still goes through env: into a script
    expect(failing(wf([...CHECKOUT, ...VALIDATE, '      - run: echo "${{ inputs.project }}"']))).toEqual([expect.stringContaining('inside a run: script')]);
  });

  it('github.head_ref, github.event.* and env.* in a run: script are reported; github.event_name is not', () => {
    for (const e of ['github.head_ref', 'github.event.pull_request.title', "github.event['issue'].title", 'env.PROJECT', "format('{0}', github.event.comment.body)"])
      expect(failing(wf([...CHECKOUT, `      - run: echo "\${{ ${e} }}"`])), e).toEqual([expect.stringContaining('inside a run: script')]);
    expect(failing(wf([...CHECKOUT, '      - run: echo "${{ github.event_name }} ${{ github.ref }} ${{ github.event_path }}"']))).toEqual([]);
    // step ids with a hyphen are not contexts
    expect(failing(wf([...CHECKOUT, '      - run: echo "${{ steps.setup-env.outputs.dir }} ${{ steps.read-inputs.outputs.x }} ${{ needs.my-github.result }}"']))).toEqual([]);
  });

  it('a whole context or an index in a run: script is reported (toJSON(github.event), toJSON(github), github[…], toJSON(inputs), toJSON(env))', () => {
    for (const e of ['toJSON(github.event)', 'toJSON(github)', "github['event']['issue']['title']", 'toJSON(inputs)', "inputs['project']", 'toJSON(env)'])
      expect(failing(wf([...CHECKOUT, `      - run: echo '\${{ ${e} }}'`])), e).toEqual([expect.stringContaining('inside a run: script')]);
  });

  it('steps the parser cannot read are reported, not passed unseen (a sequence not indented under steps:, a flow mapping)', () => {
    // the same unpinned checkout and env expression in a script, which the indented form reports as two violations
    const compact = ['    - uses: actions/checkout@v4', '    - run: echo "${{ env.FOO }}"'];
    expect(failing(wf(compact))).toEqual([expect.stringContaining('checks cannot read'), expect.stringContaining('checks cannot read')]);
    expect(failing(wf([...CHECKOUT, '      - { uses: actions/cache@v4 }']))).toEqual([expect.stringContaining('checks cannot read')]);
    // a job-level `defaults: run:` mapping is not a step, nor is `run:` in a step name
    expect(failing(wf(CHECKOUT, { job: ['    defaults:', '      run:', '        shell: bash'] }))).toEqual([]);
    expect(failing(wf(['      - name: "Dry run: no upload"', ...CHECKOUT.map((l, i) => (i === 0 ? l.replace('- ', '  ') : l))]))).toEqual([]);
  });

  it('an input passed through env: to a script is accepted', () => {
    expect(failing(wf([...CHECKOUT, '      - env:', '          PROJECT: ${{ inputs.project }}', '        run: echo "$PROJECT"']))).toEqual([]);
  });

  it('an input in an action input (with: name / path: block) is accepted only after a validating step of the same job', () => {
    // validated first, then used in the artifact name and a path: | block (not a script)
    expect(failing(wf([...CHECKOUT, ...VALIDATE, ...UPLOAD]))).toEqual([]);
    // not validated
    expect(failing(wf([...CHECKOUT, ...UPLOAD]))).toEqual([expect.stringContaining('inputs.project used outside env:/if:'), expect.stringContaining('inputs.project used outside env:/if:')]);
    // validated only after the use
    expect(failing(wf([...CHECKOUT, ...UPLOAD, ...VALIDATE]))).toHaveLength(2);
    // a pattern that lets anything through, or a check that does not fail the step, is no validation
    expect(failing(wf([...CHECKOUT, ...VALIDATE.slice(0, 4), '          [[ "$PROJECT" =~ ^.*$ ]] || exit 1', ...UPLOAD]))).toHaveLength(2);
    expect(failing(wf([...CHECKOUT, ...VALIDATE.slice(0, 4), '          [[ "$PROJECT" =~ ^[a-z0-9-]+$ ]] || echo "invalid"', ...UPLOAD]))).toHaveLength(2);
    // a validation whose failure does not stop the job, or that may be skipped, validates nothing
    expect(failing(wf([...CHECKOUT, VALIDATE[0], '        continue-on-error: true', ...VALIDATE.slice(1), ...UPLOAD]))).toHaveLength(2);
    expect(failing(wf([...CHECKOUT, VALIDATE[0], "        if: github.event_name == 'workflow_dispatch'", ...VALIDATE.slice(1), ...UPLOAD]))).toHaveLength(2);
    // a use in a step that runs after a failure runs after a failed validation too
    expect(failing(wf([...CHECKOUT, ...VALIDATE, UPLOAD[0], '        if: always()', ...UPLOAD.slice(1)]))).toHaveLength(2);
    // the whole inputs context is not covered by the validation of one input
    expect(
      failing(wf([...CHECKOUT, ...VALIDATE, `      - uses: actions/upload-artifact@${SHA}`, '        with:', '          name: ${{ toJSON(inputs) }}', '          path: output/*/qc/report.json'])),
    ).toEqual([expect.stringContaining('inputs as a whole or by index')]);
  });

  it('untrusted event data in an action input is reported; in env: and if: it is accepted', () => {
    expect(failing(wf([...CHECKOUT, `      - uses: actions/github-script@${SHA}`, '        with:', '          script: console.log("${{ github.event.issue.title }}")']))).toEqual([
      expect.stringContaining('untrusted event data'),
    ]);
    expect(
      failing(
        wf([...CHECKOUT, '      - if: ${{ github.event.pull_request.draft == false }}', '        env:', '          TITLE: ${{ github.event.pull_request.title }}', '        run: echo "$TITLE"']),
      ),
    ).toEqual([]);
  });

  // The draft-film job uploaded `output/<id>/final/*.mp4` and the whole QC directory as an artifact of a public repository.
  it('an upload of a film, a directory or an unnamed file type is reported, unless it runs only in a private repository', () => {
    const upload = (paths: string[], cond?: string) => [
      `      - uses: actions/upload-artifact@${SHA} # v4`,
      ...(cond ? [`        if: ${cond}`] : []),
      '        with:',
      '          name: x',
      '          path: |',
      ...paths.map((p) => `            ${p}`),
    ];
    const reports = ['output/*/qc/report.json', 'output/*/qc/report.md', 'output/a/stills/*.png', 'output/a/logs/*.jsonl'];
    expect(failing(wf([...CHECKOUT, ...upload(reports)]))).toEqual([]);
    for (const p of ['output/a/final/*.mp4', 'output/a/final/film.mp4', 'output/a/qc/', 'output/a/qc', 'output/a/**', 'output/a/final/a.master.mov', 'output/*'])
      expect(failing(wf([...CHECKOUT, ...upload([...reports, p])])), p).toEqual([expect.stringContaining(`uploads ${p} from a repository that may be public`)]);
    expect(failing(wf([...CHECKOUT, ...upload(['output/a/final/*.mp4'], PRIVATE_ONLY)]))).toEqual([]);
    for (const cond of ['always()', `${PRIVATE_ONLY} || always()`, `!${PRIVATE_ONLY}`]) expect(failing(wf([...CHECKOUT, ...upload(['output/a/final/*.mp4'], cond)])), cond).toHaveLength(1);
    // the job as it was
    const text = ci.L.join('\n');
    const before = text.replace(
      /(--quality draft --narration flite\n)( +- name: QC report, also of a failed run\n)/,
      (_, run: string, next: string) => `${run}${upload(['output/x/final/*.mp4', 'output/x/qc/']).join('\n')}\n${next}`,
    );
    expect(before).not.toBe(text);
    expect(publicUploads(parseWorkflow(ci.file, before))).toHaveLength(2);
  });

  it('the dependency gate after npm ci in static-and-unit, or through npm run, is reported', () => {
    const steps = (...runs: string[]) => parseWorkflow('t.yml', ['jobs:', '  static-and-unit:', '    steps:', ...runs.map((r) => `      - run: ${r}`)].join('\n'));
    expect(depsBeforeInstall(steps('node scripts/deps-report.mjs --check', 'npm ci --no-audit --no-fund'))).toEqual([]);
    expect(depsBeforeInstall(steps('npm ci --no-audit --no-fund', 'node scripts/deps-report.mjs --check'))).toEqual([expect.stringContaining('runs after npm ci')]);
    expect(depsBeforeInstall(steps('npm ci'))).toEqual([expect.stringContaining('does not run node scripts/deps-report.mjs --check')]);
    // through npm run, the project .npmrc's script-shell replaced the gate, which then passed (tests/deps-report.test.ts)
    expect(depsBeforeInstall(steps('npm run -s deps:report -- --check', 'npm ci'))).toEqual([expect.stringContaining('runs the dependency gate through npm run')]);
    expect(depsBeforeInstall(steps('node scripts/deps-report.mjs --check', 'npm run deps:report -- --check-lock', 'npm ci'))).toEqual([
      expect.stringContaining('runs the dependency gate through npm run'),
    ]);
    // another mode is not the full check
    expect(depsBeforeInstall(steps('node scripts/deps-report.mjs --check-lock', 'npm ci'))).toEqual([expect.stringContaining('does not run')]);
    // a second job: it needs the gate of its own only when it installs without waiting for a job
    const two = (...job: string[]) => parseWorkflow('t.yml', [...steps('node scripts/deps-report.mjs --check', 'npm ci').L, '  second:', ...job].join('\n'));
    expect(depsBeforeInstall(two('    steps:', '      - run: npm ci'))).toEqual(['t.yml: second does not run node scripts/deps-report.mjs --check']);
    expect(depsBeforeInstall(two('    steps:', '      - run: npm ci', '      - run: node scripts/deps-report.mjs --check'))).toEqual([expect.stringContaining('runs after npm ci')]);
    expect(depsBeforeInstall(two('    steps:', '      - run: node scripts/deps-report.mjs --check', '      - run: npm ci'))).toEqual([]);
    expect(depsBeforeInstall(two('    needs: static-and-unit', '    steps:', '      - run: npm ci'))).toEqual([]);
    // to wait is not enough: a job it waits for has to have run the gate, itself or through the jobs before it
    expect(depsBeforeInstall(two('    needs: other', '    steps:', '      - run: npm ci', '  other:', '    steps:', '      - run: echo'))).toEqual([
      't.yml: second does not run node scripts/deps-report.mjs --check',
    ]);
    expect(depsBeforeInstall(two('    needs: [other]', '    steps:', '      - run: npm ci', '  other:', '    needs: static-and-unit', '    steps:', '      - run: echo'))).toEqual([]);
    expect(depsBeforeInstall(two('    steps:', '      - run: echo'))).toEqual([]);
  });

  it('a unit job that is missing, optional, runs another tier or twice, or that integration-render does not wait for, is reported', () => {
    const text = readFileSync('.github/workflows/ci.yml', 'utf8');
    const changed = (from: string, to: string) => {
      expect(text.split(from), from).toHaveLength(2);
      return unitTests(
        parseWorkflow(
          't.yml',
          text.replace(from, () => to),
        ),
      );
    };
    const runs = [expect.stringContaining('runs the unit tests as')];
    expect(changed('        run: npm run test:heavy\n', '        run: echo\n')).toEqual(runs);
    expect(changed('        run: npm run test:heavy\n', '        run: npm run test:quick\n')).toEqual(runs);
    expect(changed('        run: npm run test:quick\n', '        run: npm test\n')).toEqual(runs);
    expect(changed('        run: npm run test:heavy\n', '        run: npm run test:heavy || true\n')).toEqual(runs);
    expect(changed('      - name: Heavy unit tests\n', '      - name: Heavy unit tests\n        continue-on-error: true\n')).toEqual([
      expect.stringContaining('a step of unit-heavy has `continue-on-error`'),
    ]);
    expect(changed('  unit-heavy:\n', "  unit-heavy:\n    if: github.ref == 'refs/heads/main'\n")).toEqual([expect.stringContaining('unit-heavy has `if`')]);
    expect(changed('    needs: [static-and-unit, unit-heavy]\n', '    needs: static-and-unit\n')).toEqual([expect.stringContaining('integration-render needs static-and-unit, not')]);
  });

  it('a signature gate that is missing, before npm ci, bypassed or replaced by an unpinned package is reported', () => {
    const steps = (...runs: string[]) => parseWorkflow('t.yml', ['jobs:', '  static-and-unit:', '    steps:', ...runs.map((r) => `      - run: ${r}`)].join('\n'));
    const ok = ['npm ci --no-audit --no-fund', 'npm audit --omit=dev --audit-level=high', 'node scripts/audit-signatures.mjs'];
    expect(auditGate(steps(...ok))).toEqual([]);
    expect(auditGate(steps(ok[0], ok[1]))).toEqual([expect.stringContaining('does not run node scripts/audit-signatures.mjs')]);
    expect(auditGate(steps(ok[0], ok[2]))).toEqual([expect.stringContaining('does not run npm audit --omit=dev --audit-level=high')]);
    expect(auditGate(steps(ok[2], ok[0], ok[1]))).toEqual([expect.stringContaining('node scripts/audit-signatures.mjs does not run after npm ci')]);
    // the bare npm audit signatures beside or instead of the script, and npm 11 fetched unpinned
    expect(auditGate(steps(...ok, 'npm audit signatures'))).toEqual([expect.stringContaining('runs npm audit signatures outside scripts/audit-signatures.mjs')]);
    expect(auditGate(steps(ok[0], ok[1], 'npx -y npm@11 audit signatures'))).toEqual([
      expect.stringContaining('does not run node scripts/audit-signatures.mjs'),
      expect.stringContaining('runs npm audit signatures outside'),
      expect.stringContaining('runs an unpinned package'),
    ]);
    expect(auditGate(steps(...ok, 'npm install -g npm@11'))).toEqual([expect.stringContaining('runs an unpinned package')]);
    // npx without --yes runs the locked local package (playwright in integration-render): not reported
    expect(auditGate(steps(...ok, 'npx playwright install --with-deps chromium'))).toEqual([]);
  });

  it('a pin comment that is not one exact release is reported (a stale major with the release in brackets, a major, none)', () => {
    const pin = (comment: string) => wf([`      - uses: actions/checkout@${SHA}${comment}`, '        with:', '          persist-credentials: false']);
    expect(pinComments(pin(' # v7.0.1'))).toEqual([]);
    for (const c of [' # v4 (v4.4.0)', ' # v4', ' # v4 v7.0.1', '']) expect(pinComments(pin(c)), c).toEqual([expect.stringContaining('pin comment is not one exact release')]);
    // a local action has no release to name
    expect(pinComments(wf(['      - uses: ./.github/actions/x']))).toEqual([]);
  });

  it("both pin rules read every uses: a job's reusable workflow as well as each step's action", () => {
    const job = (uses: string, step: string) => wf([`      - uses: ${step}`], { job: [`    uses: ${uses}`] });
    const WORKFLOW = 'org/repo/.github/workflows/x.yml';
    expect(usesEntries(job(`${WORKFLOW}@v1`, './.github/actions/x')).map((e) => e.value)).toEqual([`${WORKFLOW}@v1`, './.github/actions/x']);
    expect(pins(job(`${WORKFLOW}@v1`, './.github/actions/x'))).toEqual([expect.stringMatching(/^t\.yml:\d+: action not pinned to a full commit SHA: org\/repo/)]);
    expect(pins(job(`${WORKFLOW}@${SHA} # v1.2.3`, `actions/checkout@v4`))).toEqual([expect.stringContaining('not pinned to a full commit SHA: actions/checkout@v4')]);
    expect(pinComments(job(`${WORKFLOW}@${SHA} # v1`, `actions/checkout@${SHA} # v7.0.1`))).toEqual([expect.stringContaining('pin comment is not one exact release (# vX.Y.Z): # v1')]);
    expect(pinComments(job(`${WORKFLOW}@${SHA} # v1.2.3`, `actions/checkout@${SHA} # v7`))).toEqual([expect.stringContaining('pin comment is not one exact release (# vX.Y.Z): # v7')]);
    expect(pinComments(job(`${WORKFLOW}@${SHA} # v1.2.3`, `actions/checkout@${SHA} # v7.0.1`))).toEqual([]);
  });

  it('dependabot without a group for the action pins, or without the npm entry, is reported', () => {
    const npm = ['  - package-ecosystem: npm', '    directory: /', '    groups:', '      minor-and-patch:', "        patterns: ['*']"];
    const actions = ['  - package-ecosystem: github-actions', '    directory: /', '    schedule:', '      interval: monthly'];
    expect(dependabot(['version: 2', 'updates:', ...npm, ...actions].join('\n'))).toEqual(["dependabot.yml: 'github-actions' updates are not grouped"]);
    expect(dependabot(['version: 2', 'updates:', ...actions, '    groups:', '      actions:', "        patterns: ['*']"].join('\n'))).toEqual(["dependabot.yml: no 'npm' updates"]);
    // an empty pattern list groups nothing; a block sequence of patterns is a group
    expect(dependabot(['version: 2', 'updates:', ...npm, ...actions, '    groups:', '      actions:', '        patterns: []'].join('\n'))).toEqual([
      "dependabot.yml: 'github-actions' updates are not grouped",
    ]);
    expect(dependabot(['version: 2', 'updates:', ...npm, ...actions, '    groups:', '      actions:', '        patterns:', "          - '*'"].join('\n'))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// WP10 (docs/production/adr/ADR-041-delivery-transports.md): the delivery job, the uploads it may make from a public
// repository, the concurrency of manual runs and main, the testbeds in the validate loop and the CI home of the
// Chromium-gated tests

/** the exact condition the film package's upload carries (only a later change, after the owner's decision, may widen it) */
const PRIVATE_ONLY = 'github.event.repository.private';

/** the `path:` lines of an upload-artifact step (a single value or a block) */
function uploadPaths(w: Workflow, s: Step): string[] {
  const p = childEntries(w.L, stepGet(s, 'with')).find((e) => e.key === 'path');
  if (!p) return [];
  return BLOCK.test(p.value)
    ? w.L.slice(p.children[0], p.children[1])
        .map((l) => l.trim())
        .filter(Boolean)
    : [p.value];
}

/**
 * The delivery job's uploads: an upload of anything but the package's manifest.json and qc-report.json, the QC
 * report directory or the delivery record (delivery.json) is a film upload and carries exactly
 * `if: github.event.repository.private`; the manifest-only upload runs only when the repository is not private; the QC
 * upload runs always; nothing names an .mp4.
 */
function deliveryUploads(w: Workflow): string[] {
  const job = w.jobs.find((j) => j.id === 'delivery');
  if (!job) return [`${w.file}: no delivery job`];
  const out: string[] = [];
  const metadata = (l: string) => /\/(manifest|qc-report|delivery)\.json$/.test(l) || /^output\/\*\/qc\/report\.(json|md)$/.test(l);
  let film = 0;
  for (const s of job.steps) {
    if (!stepGet(s, 'uses')?.value.startsWith('actions/upload-artifact@')) continue;
    const paths = uploadPaths(w, s);
    const cond = stepGet(s, 'if')?.value ?? '';
    if (paths.length === 0) out.push(`${at(w, s.line)}: an upload without a path`);
    if (paths.some((l) => /\.mp4\b/.test(l))) out.push(`${at(w, s.line)}: an upload names an .mp4`);
    if (paths.every(metadata)) {
      if (paths.some((l) => l.startsWith('output/*/qc/'))) {
        if (cond !== 'always()') out.push(`${at(w, s.line)}: the QC upload does not run always()`);
      } else if (paths.every((l) => l.endsWith('/delivery.json'))) {
        // the delivery record: the catalogue's delivery (ids, hashes, relative paths), no film
      } else if (!/^\$\{\{\s*!\s*github\.event\.repository\.private\s*\}\}$/.test(cond)) out.push(`${at(w, s.line)}: the manifest-only upload is not limited to a public repository`);
      continue;
    }
    film++;
    if (cond !== PRIVATE_ONLY) out.push(`${at(w, s.line)}: the film package upload runs under "${cond}", not exactly ${PRIVATE_ONLY}`);
  }
  if (film !== 1) out.push(`${w.file}: the delivery job has ${film} film package uploads (exactly one, behind ${PRIVATE_ONLY})`);
  return out;
}

/** the test files that skip without Playwright's Chromium (a skipIf on HAS_CHROMIUM) */
const chromiumGated = (): string[] =>
  readdirSync('tests')
    .filter((f) => f.endsWith('.test.ts'))
    .filter((f) => /skipIf\([^)]*HAS_CHROMIUM/.test(readFileSync(`tests/${f}`, 'utf8')))
    .map((f) => `tests/${f}`)
    .sort();

/**
 * Chromium-gated files that need more than CI has, and run locally only (docs/TESTING.md): Blender and its assets
 * (character-sequence-blender, in the Blender lane), or more time than integration-render has room for
 * (scenario-g-recovery: three draft film runs, two of them interrupted and resumed, and two renders of one shot; 10 to
 * 13 minutes locally, and the job's limit is sized for its present runs)
 */
const CHROMIUM_CI_EXCLUDED = ['tests/character-sequence-blender.test.ts', 'tests/scenario-g-recovery.test.ts'];

describe('CI workflow: delivery, concurrency, validation and the Chromium-gated tests (WP10)', () => {
  it('the delivery input is a boolean that defaults to false, and reaches nothing but if: conditions', () => {
    const on = ci.top.find((e) => e.key === 'on')!;
    const dispatch = childEntries(ci.L, on).find((e) => e.key === 'workflow_dispatch')!;
    const inputs = childEntries(
      ci.L,
      childEntries(ci.L, dispatch).find((e) => e.key === 'inputs'),
    );
    const delivery = Object.fromEntries(
      childEntries(
        ci.L,
        inputs.find((e) => e.key === 'delivery'),
      ).map((e) => [e.key, e.value]),
    );
    expect(delivery).toMatchObject({ type: 'boolean', default: 'false' });
    const uses = ci.L.flatMap((l, i) => (/\binputs\.delivery\b/.test(l) ? [i] : []));
    expect(uses.length).toBeGreaterThanOrEqual(2);
    for (const i of uses) expect(ci.ctx[i], at(ci, i)).toBe('if');
  });

  it('the delivery job runs only on a manual dispatch with delivery=true; draft-film does not run then', () => {
    const job = ci.jobs.find((j) => j.id === 'delivery')!;
    expect(job).toBeDefined();
    const cond = job.entries.find((e) => e.key === 'if')?.value ?? '';
    expect(cond).toMatch(/^(\$\{\{\s*)?github\.event_name == 'workflow_dispatch' && inputs\.delivery(\s*\}\})?$/);
    expect(cond).not.toContain('||');
    const draft = ci.jobs.find((j) => j.id === 'draft-film')!.entries.find((e) => e.key === 'if')?.value ?? '';
    expect(draft).toMatch(/&& !inputs\.delivery\b/);
    // the delivery job validates the project id against a testbed before any use
    expect([...validatedInputs(ci, job).keys()]).toEqual(['project']);
    const validate = job.steps.find((s) => s.script.some((l) => l.text.includes('testbeds/$PROJECT/project.json')));
    expect(validate).toBeDefined();
  });

  it('the film package is uploaded only under exactly `if: github.event.repository.private`; otherwise only manifest.json and the QC report', () => {
    expect(deliveryUploads(ci)).toEqual([]);
    // the transport is told the visibility by the same expression, through env:
    const job = ci.jobs.find((j) => j.id === 'delivery')!;
    const deliverStep = job.steps.find((s) => s.script.some((l) => /fae -- deliver "\$PROJECT" --transport=github-artifact/.test(l.text)))!;
    expect(deliverStep).toBeDefined();
    const env = Object.fromEntries(childEntries(ci.L, stepGet(deliverStep, 'env')).map((e) => [e.key, e.value]));
    expect(env.FAE_REPOSITORY_PRIVATE).toBe('${{ github.event.repository.private }}');
    // the package is verified (re-hash and decode) before any upload
    const verify = job.steps.findIndex((s) => s.script.some((l) => /fae -- deliver --verify "\$PACKAGE"/.test(l.text)));
    const firstUpload = job.steps.findIndex((s) => stepGet(s, 'uses')?.value.startsWith('actions/upload-artifact@'));
    expect(verify).toBeGreaterThan(-1);
    expect(verify).toBeLessThan(firstUpload);
  });

  it('negative controls: a widened, missing or extra film upload is reported', () => {
    const text = ci.L.join('\n');
    const reparsed = (t: string) => parseWorkflow(ci.file, t);
    expect(deliveryUploads(reparsed(text))).toEqual([]);
    const widened = text.replace(`        if: ${PRIVATE_ONLY}\n`, '        if: always()\n');
    expect(widened).not.toBe(text);
    expect(deliveryUploads(reparsed(widened))).toEqual([expect.stringContaining('not exactly github.event.repository.private')]);
    const alternative = text.replace(`        if: ${PRIVATE_ONLY}\n`, `        if: ${PRIVATE_ONLY} || github.ref == 'refs/heads/main'\n`);
    expect(deliveryUploads(reparsed(alternative))).toEqual([expect.stringContaining('not exactly github.event.repository.private')]);
    const filmInPublic = text.replace(/(\$\{\{ steps\.deliver\.outputs\.package \}\}\/qc-report\.json)/, '$1\n            ${{ steps.deliver.outputs.package }}/');
    expect(deliveryUploads(reparsed(filmInPublic))).toEqual(expect.arrayContaining([expect.stringContaining('not exactly'), expect.stringContaining('2 film package uploads')]));
    const mp4 = text.replace(/(\$\{\{ steps\.deliver\.outputs\.package \}\}\/qc-report\.json)/, '$1\n            output/*/delivery/*/*.mp4');
    expect(deliveryUploads(reparsed(mp4))).toEqual(expect.arrayContaining([expect.stringContaining('names an .mp4')]));
  });

  it('QC reports are uploaded also after a failure (if: always()) in draft-film and delivery', () => {
    for (const id of ['draft-film', 'delivery']) {
      const job = ci.jobs.find((j) => j.id === id)!;
      const qc = job.steps.filter((s) => stepGet(s, 'uses')?.value.startsWith('actions/upload-artifact@') && uploadPaths(ci, s).some((l) => l.startsWith('output/*/qc/')));
      expect(qc.length, id).toBe(1);
      expect(stepGet(qc[0], 'if')?.value, id).toBe('always()');
    }
  });

  it('concurrency: per event and ref; a manual run and a run on main are never cancelled', () => {
    const c = Object.fromEntries(
      childEntries(
        ci.L,
        ci.top.find((e) => e.key === 'concurrency'),
      ).map((e) => [e.key, e.value]),
    );
    expect(c).toEqual({
      group: 'ci-${{ github.event_name }}-${{ github.ref }}',
      'cancel-in-progress': "${{ github.event_name != 'workflow_dispatch' && github.ref != 'refs/heads/main' }}",
    });
  });

  it('integration-render validates every project and every testbed spec file', () => {
    const job = ci.jobs.find((j) => j.id === 'integration-render')!;
    const loop = job.steps.flatMap((s) => s.script).find((l) => /\bfae -- validate\b/.test(l.text));
    expect(loop?.text).toMatch(/^for f in projects\/\*\/project\.json testbeds\/\*\/project\.json; do .*\|\| exit 1; done$/);
  });

  it('every Chromium-gated test file runs in integration-render, after a check that Chromium and flite are there; the multi-browser files alone, the others two at a time; a skip or a failure fails the step after every run', () => {
    const gated = chromiumGated();
    expect(gated).toEqual(
      expect.arrayContaining(['tests/camera-rigs.test.ts', 'tests/continuity-runtime.test.ts', 'tests/pipeline-run.test.ts', 'tests/render-stage-parity.test.ts', ...CHROMIUM_CI_EXCLUDED]),
    );
    const job = ci.jobs.find((j) => j.id === 'integration-render')!;
    const step = job.steps.find((s) => s.script.some((l) => /^npx vitest run /.test(l.text)))!;
    expect(step).toBeDefined();
    const lines = step.script.map((l) => l.text);
    const runs = lines.filter((l) => /^npx vitest run /.test(l));
    // every file once, over the step's vitest runs
    const filesOf = (run: string) => run.split(/\s+/).filter((t) => /^tests\/.*\.test\.ts$/.test(t));
    const files = runs.flatMap(filesOf);
    expect(files.sort()).toEqual(gated.filter((f) => !CHROMIUM_CI_EXCLUDED.includes(f)));
    // each alone, in a vitest run of its own (docs/TESTING.md): continuity-runtime timed out at 300 s beside the other
    // files' browsers; pipeline-run's render stage opens cpus − 1 = 3 browser sessions, and render-stage-parity's
    // 3-worker pass opens 2 (beside other files on a slow runner they passed 600 s and 900 s, run 50664050972)
    for (const f of ['tests/continuity-runtime.test.ts', 'tests/pipeline-run.test.ts', 'tests/render-stage-parity.test.ts']) {
      const alone = new RegExp(`^npx vitest run ${f.replace(/\./g, '\\.')} --`);
      expect(
        runs.filter((run) => run.includes(f)),
        f,
      ).toEqual([expect.stringMatching(alone)]);
    }
    // a run of several files has at most two at once: one SwiftShader render uses most of the 4 vCPU
    for (const run of runs.filter((r) => filesOf(r).length > 1)) expect(run).toMatch(/ --maxWorkers=[12] /);
    // each run writes a JSON report of its own, and the skip check after the last run reads every one of them
    const reports = runs.map((run) => /--reporter=json --outputFile="(\$RUNNER_TEMP\/[\w.-]+\.json)"/.exec(run)?.[1]);
    expect(reports.every(Boolean)).toBe(true);
    expect(new Set(reports).size).toBe(runs.length);
    const firstRun = lines.indexOf(runs[0]);
    const lastRun = lines.indexOf(runs.at(-1)!);
    expect(lines.findIndex((l) => /chromium\.executablePath\(\)/.test(l))).toBeLessThan(firstRun);
    expect(lines.findIndex((l) => /grep -qw flite/.test(l))).toBeLessThan(firstRun);
    const guard = lines.slice(lastRun + 1).find((l) => /numPendingTests/.test(l) && /process\.exit\(1\)/.test(l));
    expect(guard).toBeDefined();
    for (const report of reports) expect(guard).toContain(`"${report}"`);
    // a failed run does not end the step: every run is made, the skip check reads every report, and the step fails last
    const rc0 = lines.indexOf('rc=0');
    expect(rc0).toBeGreaterThan(-1);
    expect(rc0).toBeLessThan(firstRun);
    // set once: a later rc=0 would reset a failure of an earlier run
    expect(lines.filter((l) => /^rc=/.test(l))).toEqual(['rc=0']);
    for (const run of runs) expect(run).toMatch(/ \|\| rc=1$/);
    expect(lines.at(-1)).toBe('exit "$rc"');
    // the job's limit holds a runner 3.0x as slow as the fastest seen, with pipeline-run and render-stage-parity
    // running to their own limits (docs/TESTING.md): with the seek gate at four tiers that is about 82 minutes, and 75
    // no longer held even one of them. The minutes behind it stand there only: the workflow's comment kept two old
    // figures when the gate grew from two tiers to four
    const limit = job.entries.find((e) => e.key === 'timeout-minutes')!;
    expect(Number(limit.value)).toBeGreaterThanOrEqual(90);
    const why = ci.L.slice(job.line, limit.line)
      .filter((l) => /^\s*#/.test(l))
      .join('\n');
    expect(why).toContain('docs/TESTING.md');
    expect(why).not.toMatch(/\d+ ?min|about \d+/);
    // after the runtime bundle is built, in the job that installs Chromium
    const at_ = (re: RegExp) => job.steps.findIndex((s) => s.script.some((l) => re.test(l.text)));
    expect(at_(/npx playwright install --with-deps chromium/)).toBeGreaterThan(-1);
    expect(at_(/npm run build:runtime/)).toBeLessThan(job.steps.indexOf(step));
  });

  it('the skip check, run as the step writes it, reads every report: a skipped or todo test, or no passed test, in any report, the first included, fails it', () => {
    const job = ci.jobs.find((j) => j.id === 'integration-render')!;
    const lines = job.steps.flatMap((s) => s.script).map((l) => l.text);
    const lastRun = lines.indexOf(lines.filter((l) => /^npx vitest run /.test(l)).at(-1)!);
    const guard = lines.slice(lastRun + 1).find((l) => /numPendingTests/.test(l) && /process\.exit\(1\)/.test(l));
    // node -e "<program>" "$RUNNER_TEMP/<report>" …: in double quotes, bash passes the program as written when it holds
    // no $, ` or \ (with -e, process.argv[1] is the first report)
    const parts = /^node -e "([^"]*)"((?: "\$RUNNER_TEMP\/[\w.-]+\.json")+)$/.exec(guard ?? '');
    expect(parts, guard).not.toBeNull();
    const [, program, args] = parts!;
    expect(program).not.toMatch(/[$`\\]/);
    const names = [...args.matchAll(/"\$RUNNER_TEMP\/([\w.-]+\.json)"/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(1);
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fae-ci-skip-check-'));
    try {
      const files = names.map((n) => path.join(tmp, n));
      const clean = { numPassedTests: 3, numPendingTests: 0, numTodoTests: 0 };
      const check = (report: (i: number) => typeof clean) => {
        files.forEach((f, i) => writeFileSync(f, JSON.stringify(report(i))));
        const r = spawnSync(process.execPath, ['-e', program, ...files], { encoding: 'utf8' });
        return { status: r.status, out: r.stdout.trim().split('\n') };
      };
      const passed = (f: string) => `${f}: 3 passed, 0 skipped`;
      // every report is printed, in order, and the check passes
      expect(check(() => clean)).toEqual({ status: 0, out: files.map(passed) });
      // a skipped test in any report fails the check at that report: the first, the last and those between
      for (const [k, f] of files.entries())
        expect(
          check((i) => (i === k ? { ...clean, numPendingTests: 2 } : clean)),
          f,
        ).toEqual({ status: 1, out: [...files.slice(0, k).map(passed), `${f}: 3 passed, 2 skipped`] });
      // a todo test, or no passed test, in the first report fails it too
      expect(check((i) => (i === 0 ? { ...clean, numTodoTests: 1 } : clean))).toEqual({ status: 1, out: [`${files[0]}: 3 passed, 1 skipped`] });
      expect(check((i) => (i === 0 ? { ...clean, numPassedTests: 0 } : clean))).toEqual({ status: 1, out: [`${files[0]}: 0 passed, 0 skipped`] });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
