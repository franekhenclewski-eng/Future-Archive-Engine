/**
 * Future Archive Engine CLI.
 *
 *   npm run fae -- <command> [args]
 *
 * See README.md ("Commands") for the full reference.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Logger } from '../core/logger.js';
import { outDir, paths, projectDir, resolveRecordedPath } from '../core/paths.js';
import { buildTimeline } from '../core/timeline.js';
import { QUALITY, QUALITY_ORDER, isQualityName, type QualityName } from '../engines/render/index.js';
import { validateSpec, renderScript } from '../engines/story/index.js';
import { addReview, approve, filmStates, fileSha256, loadRecord, loadSpec, markInterruptedRuns, scriptHash } from '../pipeline/production.js';
import { dirLockHolder } from '../pipeline/dir-lock.js';
import { listDrafts } from '../pipeline/draft-history.js';
import { runPipeline, STAGES, type StageName } from '../pipeline/runner.js';
import { parseArgs } from './args.js';
import { claimNext, completeJob, enqueue, readQueue } from '../pipeline/queue.js';
import { operatorName } from '../core/config.js';

const args = parseArgs(process.argv.slice(2));
const cmd = args.cmd;
const positional = args.positional;
const flag = (name: string) => args.flags.has(name) || args.options.has(name);
const opt = (name: string) => args.options.get(name);
const operator = () => operatorName();

function qualityOpt(): QualityName {
  const q = (opt('quality') ?? 'final') as QualityName;
  if (!isQualityName(q)) throw new Error(`unknown quality "${q}" (${QUALITY_ORDER.join(', ')})`);
  return q;
}

const HELP = `Future Archive Engine

Usage: npm run fae -- <command> [options]

Story
  new <id> --topic "<topic>" [--archive N] [--seed N] [--structure S] [--world W] [--title T] [--legacy] [--defaults=all|none|A,B,…]
                                                        generate concepts + a draft spec (rule-based story engine v2;
                                                        --legacy = the original station-anomaly template)
  structures                                            list the narrative structures and story worlds
  refine <id> [--apply]                                 reword narration with a LOCAL LLM (FAE_LLM_URL, loopback only),
                                                        every proposal gated by budget/facts/critique
  validate <id>                                         validate the spec (story, refs, timing)
  script <id>                                           write projects/<id>/script.md
  deliver <id>                                          package the last film: MP4, QC, reports, spec, versions, manifest
  deliver --verify <dir>                                re-hash a delivery package against its manifest.json (exit 1 on
                                                        a changed, missing or extra file)
  retitle <id> --title "T" [--rename]                    change the title everywhere; --rename also renames the id/directory
  approve <id> script|film                              record a manual approval (bound to content hash)

Production
  produce <id> [--quality final|high|preview|draft] [--workers N] [--force[=S01,S02]] [--stop-after <stage>] [--narration P]
                                                        run the whole pipeline (resumable, cached). final needs an approved
                                                        script; draft/preview run unapproved scripts, labelled UNAPPROVED.
                                                        --narration flite = explicit scratch voice (never allowed for final)
  render <id> [--shot S05[,S06]] [--quality q] [--workers N]
                                                        render shots only (--shot: only those shots, re-rendered)
  review <id> accept|changes [--note "..."]            record YOUR creative review of the last produced film
  states <id>                                           the four states: technical QC, production readiness, creative
                                                        review, final approval
  stills <id> S01:1.5 S02:2 [--quality q]               render look-dev stills
  framing <id> [--shot S08[,S09]]                       framing preflight: where each character lands, no rendering
                                                        (exit 1 on blocking issues)
  exposure <id> [--shot S07] [--quality draft|preview]  exposure preview: 3 stills per shot judged like QC (lighting intent)
  status <id>                                           approvals, cached shots, last runs

Models (free, local, CPU)
  models status                                         which local models are cached (Kokoro TTS, Whisper ASR)
  models fetch                                          download them once into assets/cache/hf (~620 MB) from pinned
                                                        commits, each file SHA-256 verified; re-hashes files present
  models verify                                         re-hash the cached files against their pins (no download;
                                                        exit 1 on a missing or different file)
  voices                                                list the curated neural narration voices

Engines & configuration
  engines                                               engine/integration versions, contracts, dependencies and the
                                                        compatibility check (exit 1 if the set is inconsistent)
  characters [list|export|measure|check]               character library: list identities (with hashes and which
                                                        backends can draw them); export/check the generated identity
                                                        file the Blender builder reads; measure = neutral-pose
                                                        reference measurements from the identity assets (Blender)
  estimate <id> [--quality q] [--device cpu|gpu]       render time and disk per shot before rendering, each number
          [--cycles]                                    marked measured (this shot / benchmark) or theoretical
  hardware                                              Cycles backend: find Blender, list CPU/GPU render devices and
                                                        the device each profile would use (no rendering)
  config                                                series config, disabled engines and FAE_* environment variables

Queue
  queue add <id> [--quality q]                          queue a production
  queue list                                            show the queue
  queue run                                             drain the queue (sequential jobs)

Stages: ${STAGES.join(' → ')}
`;

async function produce(id: string, extra: { stopAfter?: StageName; force?: boolean | string[]; only?: string[] } = {}) {
  const forceOpt = opt('force');
  const force = extra.force ?? (forceOpt ? forceOpt.split(',') : flag('force'));
  const res = await runPipeline(id, {
    quality: qualityOpt(),
    workers: opt('workers') ? Number(opt('workers')) : undefined,
    force,
    approveScript: flag('yes') ? { by: operator() } : undefined,
    stopAfter: extra.stopAfter ?? (opt('stop-after') as StageName | undefined),
    narration: opt('narration'),
    only: extra.only,
  });
  console.log(`\nresult: ${res.status}`);
  if (res.finalFile) console.log(`film:   ${path.relative(process.cwd(), res.finalFile)}`);
  if (res.report) {
    console.log(`QC:     ${res.report.status.toUpperCase()} (${path.relative(process.cwd(), path.join(outDir(id).qc, 'report.md'))})`);
    console.log(
      `ready:  ${res.report.production.state === 'blocked' ? `BLOCKED — ${res.report.production.blockers.join('; ')}` : 'ready for review (NOT approved — run: approve <id> film after watching it)'}`,
    );
    for (const c of res.report.checks.filter((c) => c.status !== 'pass')) console.log(`  ${c.status.toUpperCase()} ${c.title}: ${c.detail}`);
  }
  console.log(`log:    ${path.relative(process.cwd(), res.logFile)}`);
  return res;
}

async function main() {
  switch (cmd) {
    case undefined:
    case 'help':
    case '--help':
      console.log(HELP);
      return;

    case 'engines': {
      const { engineStatus } = await import('../pipeline/engines.js');
      const st = engineStatus();
      for (const m of st.manifests) {
        const deps =
          Object.entries(m.dependsOn)
            .map(([d, r]) => `${d} ${r}`)
            .join(', ') || '—';
        const state = st.disabled.includes(m.id) ? 'DISABLED' : m.required ? 'required' : 'optional';
        console.log(`${m.id.padEnd(10)} v${m.version.padEnd(7)} contract ${m.contract.padEnd(6)} ${state.padEnd(9)} deps: ${deps}`);
        console.log(`${''.padEnd(10)} ${m.purpose}`);
      }
      if (st.problems.length) {
        console.log('\nINCOMPATIBLE:');
        for (const p of st.problems) console.log(`  ${p.engine}: ${p.message}`);
        process.exitCode = 1;
      } else console.log('\ncompatibility: OK');
      return;
    }

    case 'characters': {
      const { characters, identityHash, cinematicIdentitiesJson, IDENTITIES_FILE } = await import('../engines/character/index.js');
      const sub = args.positional[0] ?? 'list';
      const file = path.join(process.cwd(), IDENTITIES_FILE);
      if (sub === 'export') {
        fs.writeFileSync(file, cinematicIdentitiesJson());
        console.log(`wrote ${IDENTITIES_FILE}`);
      } else if (sub === 'measure') {
        // neutral-pose reference measurements of every cinematic identity, from its identity asset (Blender builds
        // missing ones, one at a time); written to the committed measurements file
        const { MEASUREMENTS_FILE, MeasurementsFile } = await import('../pipeline/reference-measurements.js');
        const { loadRenderConfig } = await import('../core/config.js');
        const { ensureIdentityAsset, findBlender, identityAsset, identityAssetReady } = await import('../engines/cycles/index.js');
        const { Logger } = await import('../core/logger.js');
        const log = new Logger('characters');
        const out: Record<string, unknown> = {};
        let pose = '';
        for (const d of Object.values(characters).filter((c) => c.cinematic)) {
          let a = identityAsset(d);
          if (!identityAssetReady(a)) {
            const blender = findBlender(loadRenderConfig()).install;
            if (!blender) throw new Error(`${d.id}: identity asset ${a.name} not built and Blender not found (FAE_BLENDER)`);
            a = await ensureIdentityAsset(d, blender.path, log);
          }
          const doc = JSON.parse(fs.readFileSync(a.measurements, 'utf8'));
          if (doc.identityHash !== identityHash(d)) throw new Error(`${a.measurements}: identity hash ${doc.identityHash}, expected ${identityHash(d)}`);
          pose = doc.referencePose;
          out[d.id] = { identityHash: doc.identityHash, asset: a.name, blender: doc.blender, metres: doc.measurements };
          console.log(`${d.id.padEnd(16)} shoulder ${doc.measurements.shoulderHeight} m  reach ${doc.measurements.reach} m  (${a.name})`);
        }
        const file = MeasurementsFile.parse({
          $comment: 'GENERATED by `npm run fae -- characters measure` from the identity assets (identity_asset.py, reference pose P0). Do not edit.',
          schema: 1,
          pose,
          characters: out,
        });
        fs.writeFileSync(path.join(process.cwd(), MEASUREMENTS_FILE), JSON.stringify(file, null, 2) + '\n');
        console.log(`wrote ${MEASUREMENTS_FILE}`);
      } else if (sub === 'check') {
        const { staleMeasurements, MEASUREMENTS_FILE } = await import('../pipeline/reference-measurements.js');
        const stale = staleMeasurements();
        if (stale.length) {
          console.log(`${MEASUREMENTS_FILE} is out of date (${stale.join('; ')}): run \`npm run fae -- characters measure\``);
          process.exitCode = 1;
        }
        const ok = fs.existsSync(file) && fs.readFileSync(file, 'utf8') === cinematicIdentitiesJson();
        console.log(ok ? `${IDENTITIES_FILE} is up to date` : `${IDENTITIES_FILE} is out of date: run \`npm run fae -- characters export\``);
        if (!ok) process.exitCode = 1;
      } else
        for (const d of Object.values(characters))
          console.log(
            `${d.id.padEnd(16)} ${identityHash(d)}  ${d.height.toFixed(2)} m  backends: threejs${d.cinematic ? `, cycles (${d.cinematic.system} ${d.cinematic.systemVersion}, ${d.cinematic.preset}/${d.cinematic.helmet})` : ''}  ${d.name}`,
          );
      return;
    }
    case 'hardware': {
      const { loadRenderConfig, cyclesEnabled } = await import('../core/config.js');
      const { findBlender, detectHardware, chooseDevice } = await import('../engines/cycles/index.js');
      const cfg = loadRenderConfig();
      const found = findBlender(cfg);
      console.log(`cycles backend: ${cyclesEnabled() ? 'ENABLED' : 'disabled (config/render.json; FAE_CYCLES=1 enables it for a session)'}`);
      if (!found.install) {
        console.log(`blender: not found (>= ${cfg.cycles.minVersion})${found.tried.length ? ` — ${found.tried.join('; ')}` : ''}`);
        process.exitCode = 1;
        return;
      }
      console.log(`blender: ${found.install.path} (${found.install.version})`);
      const hw = await detectHardware(found.install.path);
      console.log(`cpu:     ${hw.cpu.model} — ${hw.cpu.threads} threads`);
      console.log(`gpus:    ${hw.gpus.length ? hw.gpus.map((g) => `${g.backend} ${g.name}`).join('; ') : 'none (CPU rendering only)'}`);
      const requested = (process.env.FAE_CYCLES_DEVICE as 'auto' | 'cpu' | 'gpu' | undefined) ?? cfg.cycles.device;
      console.log(`device:  ${requested} → ${chooseDevice(requested, hw)}`);
      return;
    }
    case 'estimate': {
      const id = positional[0];
      if (!id) throw new Error('usage: estimate <id> [--quality draft|preview|final] [--device cpu|gpu] [--cycles]');
      const spec = loadSpec(id);
      const { diskSummary, estimateFilm, loadBenchmarks, measuredShots } = await import('../pipeline/estimate.js');
      const { cyclesEnabled } = await import('../core/config.js');
      const quality = qualityOpt();
      const device = (opt('device') ?? 'cpu') as 'cpu' | 'gpu';
      const bench = loadBenchmarks();
      const { planWorkers, availableMemoryMB } = await import('../pipeline/cache.js');
      const { WORKER_MEMORY_MB } = await import('../engines/render/index.js');
      const os = await import('node:os');
      // the same worker plan the runner would make on this machine now
      const workers = planWorkers({
        requested: opt('workers') ? Number(opt('workers')) : undefined,
        cpus: os.cpus().length,
        availableMB: availableMemoryMB(),
        perWorkerMB: WORKER_MEMORY_MB[quality],
        pending: spec.shots.length,
      }).workers;
      const e = estimateFilm(spec, { quality, device, workers, cyclesOn: flag('cycles') || cyclesEnabled(), bench, measured: measuredShots(id, quality) });
      const fmt = (s: number | null) => (s === null ? '?' : s >= 3600 ? `${(s / 3600).toFixed(1)} h` : s >= 120 ? `${Math.round(s / 60)} min` : `${s} s`);
      console.log(`${id} — ${quality}, ${device} (benchmarks: ${bench.machine}, ${bench.measuredAt})`);
      for (const s of e.shots) console.log(`  ${s.shot}  ${s.backend.padEnd(7)} ${String(s.frames).padStart(5)} fr  ${fmt(s.seconds).padStart(8)}  ${s.basis.padEnd(21)} ${s.note}`);
      console.log(`render wall clock: ${fmt(e.wallSeconds)} (Cycles one shot at a time, Three.js on ${e.workers} workers)`);
      console.log(
        `render total, one worker: ${fmt(e.totalSeconds)}  (${Object.entries(e.byBasis)
          .filter(([, v]) => v)
          .map(([k, v]) => `${k} ${fmt(v)}`)
          .join(', ')})`,
      );
      console.log(`disk (shot MP4s + Cycles frames): ${diskSummary(e)}`);
      for (const a of e.assumptions) console.log(`assumption: ${a}`);
      console.log('render only: audio, captions, compose and QC add about 1–2 min per film at draft (docs/PERFORMANCE.md)');
      return;
    }
    case 'config': {
      const { loadSeriesConfig, loadEnginesConfig, ENV_VARS } = await import('../core/config.js');
      console.log('config/series.json:', JSON.stringify(loadSeriesConfig(), null, 2));
      console.log('config/engines.json:', JSON.stringify(loadEnginesConfig()));
      console.log('\nenvironment (values of FAE_* shown only as set/unset):');
      for (const [k, d] of Object.entries(ENV_VARS)) console.log(`  ${k.padEnd(17)} ${process.env[k] !== undefined ? 'set  ' : 'unset'}  ${d}`);
      return;
    }

    case 'new': {
      const [id] = positional;
      const topic = opt('topic');
      if (!id || !topic) throw new Error('usage: new <id> --topic "<topic>"');
      const { generateProject } = await import('../engines/story/index.js');
      // titles already used by other files in the series (the generator penalises repeats)
      const usedTitles = fs
        .readdirSync(paths.projects)
        .filter((d) => d !== id && fs.existsSync(path.join(paths.projects, d, 'project.json')))
        .map((d) => JSON.parse(fs.readFileSync(path.join(paths.projects, d, 'project.json'), 'utf8')).title as string);
      const base = { id, topic, archiveNumber: Number(opt('archive') ?? 0) || undefined, seed: Number(opt('seed') ?? 0) || undefined, usedTitles };
      const r = flag('legacy') ? generateProject(base) : (await import('../engines/story/index.js')).generateStory({ ...base, structure: opt('structure'), world: opt('world'), title: opt('title') });
      const dir = projectDir(id);
      if (fs.existsSync(path.join(dir, 'project.json')) && !flag('overwrite')) throw new Error(`${dir}/project.json exists (use --overwrite)`);
      // new-production defaults (decision D1): each option on its own, written into the spec, recorded in spec.defaults
      const { applyProductionDefaults, parseDefaultsSelection } = await import('../core/production-defaults.js');
      const defaults = applyProductionDefaults(r.spec, parseDefaultsSelection(opt('defaults')));
      for (const a of defaults.applied)
        console.log(`default ${a.option}@${a.version}: ${a.changes.length ? a.changes.map((c) => `${c.field} = ${JSON.stringify(c.value)}`).join('; ') : `nothing written (${a.skipped})`}`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(r.spec, null, 2) + '\n');
      fs.writeFileSync(path.join(dir, 'concepts.md'), r.conceptsMarkdown);
      fs.writeFileSync(path.join(dir, 'script.md'), renderScript(r.spec));
      console.log(r.conceptsMarkdown);
      const issues = validateSpec(r.spec);
      console.log(
        `draft spec: ${path.relative(process.cwd(), dir)}/project.json — ${issues.filter((i) => i.severity === 'error').length} error(s), ${issues.filter((i) => i.severity === 'warning').length} warning(s)`,
      );
      for (const i of issues) console.log(`  ${i.severity.toUpperCase()} ${i.shot ?? ''} ${i.message}`);
      return;
    }

    case 'refine': {
      const spec = loadSpec(positional[0]);
      const { modelFromEnv, refineNarration } = await import('../engines/story/index.js');
      const model = modelFromEnv();
      if (!model)
        throw new Error(
          'no local model configured: start an OpenAI-compatible server on this machine (llama.cpp, Ollama, LM Studio) and set FAE_LLM_URL=http://127.0.0.1:<port>/v1 — see docs/STORY_RULES.md',
        );
      const r = await refineNarration(spec, model);
      for (const p of r.proposals) console.log(`${p.accepted ? 'ACCEPT' : 'reject'} ${p.shot} "${p.before}" → ${p.after === null ? '—' : `"${p.after}"`} (${p.reason})`);
      if (flag('apply')) {
        fs.writeFileSync(path.join(projectDir(spec.id), 'project.json'), JSON.stringify(r.spec, null, 2) + '\n');
        console.log(`applied ${r.proposals.filter((p) => p.accepted).length} change(s) to project.json — re-run validate and re-approve the script`);
      } else console.log('dry run (use --apply to write project.json)');
      return;
    }

    case 'structures': {
      const { STRUCTURES } = await import('../engines/story/index.js');
      const { WORLDS } = await import('../engines/story/index.js');
      console.log('Narrative structures');
      for (const st of Object.values(STRUCTURES)) console.log(`  ${st.id.padEnd(28)} ${st.summary} [ending: ${st.ending}]`);
      console.log('\nStory worlds');
      for (const w of Object.values(WORLDS)) console.log(`  ${w.id.padEnd(28)} ${w.name}: ${[w.exterior, w.main, w.second].filter(Boolean).join(', ')}`);
      return;
    }

    case 'validate': {
      const spec = loadSpec(positional[0]);
      const { backendIssues } = await import('../pipeline/backends.js');
      const { reachIssues } = await import('../pipeline/staging.js');
      const issues = [...validateSpec(spec), ...backendIssues(spec), ...reachIssues(spec)];
      const tl = buildTimeline(spec);
      console.log(`${spec.id}: ${spec.shots.length} shots, ${tl.duration.toFixed(2)} s, ${tl.totalFrames} frames`);
      for (const i of issues) console.log(`  ${i.severity.toUpperCase()} ${i.shot ?? '   '} ${i.message}`);
      const errors = issues.filter((i) => i.severity === 'error').length;
      console.log(errors ? `✗ ${errors} error(s)` : `✓ valid (${issues.length} warning(s))`);
      process.exitCode = errors ? 1 : 0;
      return;
    }

    case 'script': {
      const spec = loadSpec(positional[0]);
      const f = path.join(projectDir(spec.id), 'script.md');
      fs.writeFileSync(f, renderScript(spec));
      console.log(`wrote ${path.relative(process.cwd(), f)} (spec hash ${scriptHash(spec)})`);
      return;
    }

    case 'deliver': {
      const { deliver, verifyDelivery } = await import('../pipeline/deliver.js');
      if (flag('verify')) {
        const dir = opt('verify') || positional[0];
        if (!dir) throw new Error('usage: deliver --verify <delivery dir>');
        const v = verifyDelivery(path.resolve(dir));
        for (const p of v.problems) console.log(`  ${p.issue.toUpperCase()} ${p.path}: ${p.detail}`);
        console.log(v.problems.length ? `✗ ${v.problems.length} problem(s): the package does not match its manifest.json` : `✓ ${v.files} file(s) match manifest.json`);
        process.exitCode = v.problems.length ? 1 : 0;
        return;
      }
      const r = deliver(positional[0]);
      console.log(`${path.relative(process.cwd(), r.dir)}/`);
      for (const f of r.files) console.log(`  ${f.path.padEnd(48)} ${String(f.bytes).padStart(10)}  ${f.sha256.slice(0, 12)}`);
      console.log(`\nlimitations (${r.limitations.length}):`);
      for (const l of r.limitations) console.log(`  - ${l}`);
      return;
    }

    case 'retitle': {
      const id = positional[0];
      const title = opt('title');
      if (!id || !title) throw new Error('usage: retitle <id> --title "New Title" [--rename]');
      const { retitleProject } = await import('../pipeline/identity.js');
      const r = retitleProject(id, title, { rename: flag('rename') });
      for (const c of r.changes) console.log(`  ${c}`);
      for (const m of r.moved) console.log(`  moved ${m}`);
      if (!r.changes.length) console.log('  nothing to change');
      console.log(`\n${r.id}: the spec changed, so its script needs a fresh approval (npm run fae -- approve ${r.id} script, by you).`);
      if (r.moved.length) console.log('Commit the directory move with git (git add -A projects/). History entries keep their old paths.');
      return;
    }

    case 'approve': {
      const [id, what] = positional;
      const spec = loadSpec(id);
      if (what === 'script') {
        const errors = validateSpec(spec).filter((i) => i.severity === 'error');
        if (errors.length) throw new Error(`cannot approve: ${errors.length} validation error(s)`);
        approve(id, 'script', scriptHash(spec), operator(), opt('note'));
        console.log(`script approved (hash ${scriptHash(spec)})`);
      } else if (what === 'film') {
        const rec = loadRecord(id);
        const last = [...rec.history].reverse().find((h) => h.output);
        if (!last?.output) throw new Error('no produced film to approve');
        if (last.qc === 'fail') throw new Error('the last film failed QC — it cannot be approved');
        if (last.quality !== 'final') throw new Error(`the last film is a ${last.quality} render — only a final-quality film can be approved`);
        if (!last.production) throw new Error('the last film was produced before production-readiness checks existed — produce it again');
        if (last.production.state === 'blocked') throw new Error(`the last film is BLOCKED from production readiness — it cannot be approved:\n  ${last.production.blockers.join('\n  ')}`);
        const review = [...(rec.reviews ?? [])].reverse().find((r) => r.hash === last.output!.sha256);
        if (review?.state === 'changes-requested') throw new Error(`the creative review of this film requested changes (${review.by}: ${review.note ?? 'no note'}) — produce a new version first`);
        const file = resolveRecordedPath(last.output.file);
        if (!fs.existsSync(file) || fileSha256(file) !== last.output.sha256) throw new Error(`film file missing or changed since QC: ${last.output.file}`);
        approve(id, 'film', last.output.sha256, operator(), opt('note'));
        console.log(`film approved: ${last.output.file} (sha256 ${last.output.sha256.slice(0, 16)}…) — ready to publish`);
      } else throw new Error('usage: approve <id> script|film');
      return;
    }

    case 'produce': {
      const res = await produce(positional[0]);
      process.exitCode = res.status === 'failed' ? 1 : 0;
      return;
    }

    case 'render': {
      const shot = opt('shot');
      const res = await produce(positional[0], { stopAfter: 'render', force: shot ? shot.split(',') : flag('force'), only: shot ? shot.split(',') : undefined });
      process.exitCode = res.status === 'failed' ? 1 : 0;
      return;
    }

    case 'stills': {
      const [id, ...shots] = positional;
      const spec = loadSpec(id);
      const { renderStills } = await import('../engines/render/host/index.js');
      const files = await renderStills(
        spec,
        shots.map((s) => ({ shotId: s.split(':')[0], time: Number(s.split(':')[1] ?? 1) })),
        QUALITY[(opt('quality') as QualityName) ?? 'preview'],
        path.join(paths.output, id, 'stills'),
        new Logger('stills'),
      );
      files.forEach((f) => console.log(path.relative(process.cwd(), f)));
      return;
    }

    case 'framing': {
      const id = positional[0];
      const spec = loadSpec(id);
      const { framingPreflight } = await import('../pipeline/framing.js');
      const shot = opt('shot');
      const r = await framingPreflight(spec, { shots: shot ? shot.split(',') : undefined, log: new Logger('framing', { minLevel: 'warn' }) });
      for (const [sid, samples] of Object.entries(r.samples)) {
        const shotSpec = spec.shots.find((s) => s.id === sid)!;
        const parts = shotSpec.characters.map((c) => {
          const vs = samples.map((x) => x.views.find((v) => v.cast === c.cast));
          const seen = vs.filter((v) => v && (v.head || v.chest)).length;
          return `${c.cast}[${c.framing ?? 'required'}] ${seen}/${vs.length}${vs.some((v) => v?.headOccluded) ? ' (head occluded)' : ''}`;
        });
        console.log(`${sid}  ${parts.join('  ')}`);
      }
      console.log(
        `\n${r.issues.length ? r.issues.map((i) => `${i.blocking ? 'BLOCKING' : 'WARN    '} ${i.shot} ${i.kind}: ${i.detail}`).join('\n') : 'no framing issues'}  (${r.seconds.toFixed(1)} s)`,
      );
      if (r.issues.some((i) => i.blocking)) process.exitCode = 1;
      return;
    }

    case 'exposure': {
      const id = positional[0];
      const spec = loadSpec(id);
      const { exposurePreview } = await import('../pipeline/exposure.js');
      const shot = opt('shot');
      const q = (opt('quality') ?? 'draft') as QualityName;
      if (q !== 'draft' && q !== 'preview') throw new Error('exposure previews run at draft or preview quality; final quality is for approved films');
      const r = await exposurePreview(spec, { shots: shot ? shot.split(',') : undefined, quality: q, log: new Logger('exposure', { minLevel: 'warn' }) });
      for (const x of r.shots) {
        const subj = x.subject ? `  subject contrast ${x.subject.contrast} highlight ${x.subject.highlight}${x.subject.readable ? ' reads' : ' does NOT read'}` : '';
        const clip = x.centreClipped !== undefined ? `  centre clipped ${(x.centreClipped * 100).toFixed(1)}%` : '';
        console.log(
          `${x.shot}  ${x.verdict.padEnd(10)} intent ${x.intent.padEnd(8)} mean ${String(x.mean).padStart(5)}  p99 ${String(x.p99).padStart(5)}  contrast ${String(x.contrast).padStart(5)}${subj}${clip}`,
        );
      }
      console.log(`\nstills: ${path.relative(process.cwd(), path.dirname(r.files[0] ?? '.'))}  (${r.seconds.toFixed(1)} s, ${q} quality — a guide, not QC of the film)`);
      if (r.shots.some((x) => x.verdict === 'black')) process.exitCode = 1;
      return;
    }

    case 'review': {
      const [id, verdict] = positional;
      if (verdict !== 'accept' && verdict !== 'changes') throw new Error('usage: review <id> accept|changes [--note "..."]');
      const rec = loadRecord(id);
      const last = [...rec.history].reverse().find((h) => h.output);
      if (!last?.output) throw new Error('no produced film to review');
      const file = resolveRecordedPath(last.output.file);
      if (!fs.existsSync(file) || fileSha256(file) !== last.output.sha256) throw new Error(`film file missing or changed since it was produced: ${last.output.file}`);
      addReview(id, {
        hash: last.output.sha256,
        file: last.output.file,
        state: verdict === 'accept' ? 'accepted' : 'changes-requested',
        by: operator(),
        at: new Date().toISOString(),
        note: opt('note'),
      });
      console.log(`creative review recorded for ${last.output.file}: ${verdict === 'accept' ? 'accepted' : 'changes requested'} (this is not the final approval)`);
      return;
    }

    case 'states': {
      const id = positional[0];
      const spec = loadSpec(id);
      const s = filmStates(loadRecord(id), scriptHash(spec));
      console.log(`${spec.id} — ARCHIVE ${String(spec.archiveNumber).padStart(3, '0')} — ${spec.title}`);
      console.log(`script:              ${s.scriptApproved}`);
      console.log(`last film:           ${s.file ?? '—'}${s.quality ? ` (${s.quality})` : ''}${s.file && !fs.existsSync(s.file) ? ' — file not in this container' : ''}`);
      console.log(`1 technical QC:      ${s.technical}`);
      console.log(`2 production:        ${s.production.state}${s.production.blockers.map((b) => `\n                       - ${b}`).join('')}`);
      console.log(`3 creative review:   ${s.creative.state}${s.creative.by ? ` (${s.creative.by}${s.creative.note ? `: ${s.creative.note}` : ''})` : ''}`);
      console.log(`4 final approval:    ${s.approval.state}${s.approval.by ? ` (${s.approval.by} ${s.approval.at})` : ''}`);
      return;
    }

    case 'status': {
      const id = positional[0];
      const spec = loadSpec(id);
      const rec = loadRecord(id);
      const h = scriptHash(spec);
      console.log(`${spec.id} — ARCHIVE ${String(spec.archiveNumber).padStart(3, '0')} — ${spec.title}`);
      console.log(
        `script approval: ${rec.approvals.script ? (rec.approvals.script.hash === h ? `✓ ${rec.approvals.script.by} ${rec.approvals.script.at}` : '✗ stale (spec changed since approval)') : '✗ not approved'}`,
      );
      console.log(`film approval:   ${rec.approvals.film ? `✓ ${rec.approvals.film.by} ${rec.approvals.film.at}` : '✗ not approved'}`);
      const stateFile = outDir(id).state;
      if (fs.existsSync(stateFile)) {
        const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        for (const [q, shots] of Object.entries(st.shots as Record<string, Record<string, { msPerFrame: number; errors: number }>>))
          console.log(`rendered (${q}): ${Object.keys(shots).sort().join(' ')}`);
      }
      // a run whose process is gone is reported interrupted (recorded so by the next run); one from before run locks
      // cannot be checked: running?
      markInterruptedRuns(rec, dirLockHolder(outDir(id).base));
      const shown = rec.history.slice(-5);
      for (const run of shown)
        console.log(
          `  ${run.runId} ${run.quality.padEnd(7)} ${(run.status === 'running' && !run.runner ? 'running?' : run.status).padEnd(17)} qc=${run.qc ?? '-'} ${run.output?.archived ?? run.output?.file ?? ''} ${run.error ?? ''}`,
        );
      if (shown.some((r) => r.status === 'running' && !r.runner)) console.log('  running? = recorded before runs kept their process: whether that run still runs cannot be checked');
      const drafts = listDrafts(id);
      if (drafts.length) console.log(`draft history (${drafts.length} kept in this container): ${drafts.map((d) => `${d.quality}/${d.runId} ${d.sha256.slice(0, 8)}`).join(', ')}`);
      const last = rec.history.at(-1);
      if (last?.timing) {
        const r = last.timing.render;
        const stages = Object.entries(last.stages)
          .map(([k, v]) => `${k} ${v.seconds !== undefined ? `${Math.round(v.seconds)}s` : v.status}`)
          .join(', ');
        console.log(
          `last run: rendered ${r.rendered.length} shot(s) / reused ${r.cached.length} cached; ${r.framesRendered} frames${r.msPerFrame ? ` at ${r.msPerFrame} ms/frame` : ''}; ${r.workers} worker(s) (limited by ${r.limitedBy})`,
        );
        console.log(`          ${stages}`);
      }
      if (last?.engine)
        console.log(`engine:   v${last.engine.engine} git ${last.engine.git}${last.engine.dirty ? ' (uncommitted changes)' : ''}, runtime ${last.engine.runtime}, node ${last.engine.node}`);
      return;
    }

    case 'models': {
      const { MODELS, modelCached, modelCacheDir } = await import('../integrations/models/index.js');
      if (positional[0] === 'fetch') {
        const { fetchModel } = await import('../integrations/models/index.js');
        for (const m of Object.values(MODELS)) {
          if (!modelCached(m)) console.log(`· ${m.id}: ${m.repo} @ ${m.revision} (~${m.approxMB} MB, ${m.licence})`);
          const r = await fetchModel(m, { log: (l) => console.log(l) });
          console.log(`✓ ${m.id} cached, ${m.files.length} files match their SHA-256 pins @ ${m.revision.slice(0, 12)}${r.downloaded.length ? ` (${r.downloaded.length} downloaded)` : ''}`);
        }
      } else if (positional[0] === 'verify') {
        const { verifyModel } = await import('../integrations/models/index.js');
        for (const m of Object.values(MODELS)) {
          const problems = await verifyModel(m);
          console.log(problems.length ? `✗ ${m.id} ${m.repo} @ ${m.revision.slice(0, 12)}:` : `✓ ${m.id} ${m.files.length} files match their SHA-256 pins @ ${m.revision.slice(0, 12)}`);
          for (const p of problems) console.log(`    ${p}`);
          if (problems.length) process.exitCode = 1;
        }
      } else if (!positional[0] || positional[0] === 'status') {
        console.log(`cache: ${modelCacheDir()}`);
        for (const m of Object.values(MODELS)) console.log(`${modelCached(m) ? '✓' : '✗'} ${m.id.padEnd(8)} ${m.repo} @ ${m.revision.slice(0, 12)} — ${m.purpose}; ${m.licence}`);
      } else throw new Error('usage: models status|fetch|verify');
      return;
    }

    case 'voices': {
      const { KOKORO_VOICES } = await import('../engines/audio/index.js');
      for (const [id, v] of Object.entries(KOKORO_VOICES)) console.log(`${id.padEnd(10)} ${JSON.stringify(v)}`);
      return;
    }

    case 'queue': {
      const sub = positional[0];
      if (sub === 'add') {
        loadSpec(positional[1]);
        const j = await enqueue(positional[1], qualityOpt());
        console.log(`queued ${j.id}: ${j.project} (${j.quality})`);
      } else if (sub === 'list') {
        for (const j of readQueue()) console.log(`${j.id} ${j.project} ${j.quality} ${j.status} attempts=${j.attempts} ${j.result ?? ''}`);
      } else if (sub === 'run') {
        for (let job = await claimNext(); job; job = await claimNext()) {
          console.log(`\n=== ${job.id}: ${job.project} (${job.quality}) ===`);
          try {
            const res = await runPipeline(job.project, { quality: job.quality, workers: opt('workers') ? Number(opt('workers')) : undefined });
            await completeJob(job.id, res.status === 'failed' ? 'failed' : 'done', res.status);
          } catch (e) {
            await completeJob(job.id, 'failed', (e as Error).message);
          }
        }
        console.log('queue empty');
      } else throw new Error('usage: queue add|list|run');
      return;
    }

    default:
      console.log(HELP);
      throw new Error(`unknown command "${cmd}"`);
  }
}

main().catch((e) => {
  console.error(`\x1b[31merror:\x1b[0m ${(e as Error).message}`);
  process.exitCode = 1;
});
