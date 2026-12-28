/**
 * Future Archive Engine CLI.
 *
 *   npm run fae -- <command> [args]
 *
 * See README.md ("Commands") for the full reference. Commands with their own module live in src/cli/commands/ and are
 * discovered at start (command.ts); the others are below.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Logger } from '../core/logger.js';
import { paths, projectDir, resolveRecordedPath, scratchProjectsDir } from '../core/paths.js';
import { buildTimeline } from '../core/timeline.js';
import { QUALITY, type QualityName } from '../engines/render/index.js';
import { validateSpec, renderScript } from '../engines/story/index.js';
import { addReview, filmStates, fileSha256, loadRecord, loadSpec, scriptHash } from '../pipeline/production.js';
import { STAGES } from '../pipeline/run-context.js';
import { parseArgs } from './args.js';
import { buildHelp, discoverCommands, flag as flagOf, operator, opt as optOf, qualityArg, qualityOpt as qualityOf, type HelpEntry } from './command.js';

const args = parseArgs(process.argv.slice(2));
const cmd = args.cmd;
const positional = args.positional;
const flag = (name: string) => flagOf(args, name);
const opt = (name: string) => optOf(args, name);
const qualityOpt = (): QualityName => qualityOf(args);

const HELP_HEAD = `Future Archive Engine

Usage: npm run fae -- <command> [options]
`;

/** The help lines of the commands handled in this file (the command modules bring their own). */
const HELP_ENTRIES: HelpEntry[] = [
  {
    name: 'new',
    section: 'Story',
    usage: `  new <id> --topic "<topic>" [--archive N] [--seed N] [--structure S] [--world W] [--title T] [--legacy] [--defaults=all|none|A,B,…]
                                                        generate concepts + a draft spec (rule-based story engine v2;
                                                        --legacy = the original station-anomaly template)`,
  },
  { name: 'structures', section: 'Story', usage: `  structures                                            list the narrative structures and story worlds` },
  {
    name: 'refine',
    section: 'Story',
    usage: `  refine <id> [--apply]                                 reword narration with a LOCAL LLM (FAE_LLM_URL, loopback only),
                                                        every proposal gated by budget/facts/critique`,
  },
  { name: 'validate', section: 'Story', usage: `  validate <id>                                         validate the spec (story, refs, timing)` },
  { name: 'script', section: 'Story', usage: `  script <id>                                           write projects/<id>/script.md` },
  { name: 'retitle', section: 'Story', usage: `  retitle <id> --title "T" [--rename]                    change the title everywhere; --rename also renames the id/directory` },
  { name: 'review', section: 'Production', usage: `  review <id> accept|changes [--note "..."]            record YOUR creative review of the last produced film` },
  {
    name: 'states',
    section: 'Production',
    usage: `  states <id>                                           the four states: technical QC, production readiness, creative
                                                        review, final approval`,
  },
  {
    name: 'stills',
    section: 'Production',
    usage: `  stills <id> S01:1.5 S02:2 [--quality q]               render look-dev stills with the newest figures of the library
         [--as-production]                              … or with those that a film draws today`,
  },
  {
    name: 'framing',
    section: 'Production',
    usage: `  framing <id> [--shot S08[,S09]]                       framing preflight: where each character lands, no rendering
                                                        (exit 1 on blocking issues)`,
  },
  { name: 'exposure', section: 'Production', usage: `  exposure <id> [--shot S07] [--quality draft|preview]  exposure preview: 3 stills per shot judged like QC (lighting intent)` },
  {
    name: 'models',
    section: 'Models (free, local, CPU)',
    usage: `  models status                                         which local models are cached (Kokoro TTS, Whisper ASR)
  models fetch                                          download them once into assets/cache/hf (~620 MB) from pinned
                                                        commits, each file SHA-256 verified; re-hashes files present
  models verify                                         re-hash the cached files against their pins (no download;
                                                        exit 1 on a missing or different file)`,
  },
  { name: 'voices', section: 'Models (free, local, CPU)', usage: `  voices                                                list the curated neural narration voices` },
  {
    name: 'engines',
    section: 'Engines & configuration',
    usage: `  engines                                               engine/integration versions, contracts, dependencies, how each
                                                        is switched (activation, state now, production consumer, gate
                                                        document) and the compatibility check (exit 1 if the set is
                                                        inconsistent)`,
  },
  {
    name: 'characters',
    section: 'Engines & configuration',
    usage: `  characters [list|export|measure|check]               character library: list identities (with hashes and which
                                                        backends can draw them); export/check the generated identity
                                                        file the Blender builder reads; measure = neutral-pose
                                                        reference measurements from the identity assets (Blender)`,
  },
  {
    name: 'estimate',
    section: 'Engines & configuration',
    usage: `  estimate <id> [--quality q] [--device=cpu|gpu]       render time and disk per shot before rendering, each number
          [--cycles]                                    marked measured (this shot / benchmark) or theoretical`,
  },
  {
    name: 'hardware',
    section: 'Engines & configuration',
    usage: `  hardware                                              Cycles backend: find Blender, list CPU/GPU render devices and
                                                        the device each profile would use (no rendering)`,
  },
  { name: 'config', section: 'Engines & configuration', usage: `  config                                                series config, disabled engines and FAE_* environment variables` },
];

async function main() {
  const commands = await discoverCommands();
  const HELP = buildHelp(HELP_HEAD, [...HELP_ENTRIES, ...commands.values()], `Stages: ${STAGES.join(' → ')}\n`);
  const command = cmd === undefined ? undefined : commands.get(cmd);
  if (command) return command.run(args);
  switch (cmd) {
    case undefined:
    case 'help':
    case '--help':
      console.log(HELP);
      return;

    case 'engines': {
      const { engineStatus, activationReport } = await import('../pipeline/engines.js');
      const st = engineStatus();
      const activation = activationReport({ disabled: st.disabled });
      for (const m of st.manifests) {
        const deps =
          Object.entries(m.dependsOn)
            .map(([d, r]) => `${d} ${r}`)
            .join(', ') || '—';
        // "disabled" switches only the engines whose activation says so (ADR-048); any other name in it is a problem below
        const off = m.activation?.switch === 'engines-config' && st.disabled.includes(m.id);
        const state = off ? 'DISABLED' : m.required ? 'required' : 'optional';
        console.log(`${m.id.padEnd(10)} v${m.version.padEnd(7)} contract ${m.contract.padEnd(6)} ${state.padEnd(9)} deps: ${deps}`);
        console.log(`${''.padEnd(10)} ${m.purpose}`);
        // ADR-048: how it is switched, its state now, whether a production consumes it, what opens it
        for (const a of activation.filter((r) => r.id === m.id || r.id.startsWith(`${m.id}/`)))
          console.log(
            `${''.padEnd(10)} ${a.id === m.id ? 'activation' : `feature ${a.id.slice(m.id.length + 1)}`}: ${a.switch}, it ${a.how}; now ${a.state}; production consumer: ${a.production ? 'yes' : 'no'}${a.gate ? `; opens with ${a.gate}` : ''}`,
          );
      }
      if (st.problems.length) {
        console.log('\nINCOMPATIBLE:');
        for (const p of st.problems) console.log(`  ${p.engine}: ${p.message}`);
        process.exitCode = 1;
      } else console.log('\ncompatibility: OK');
      return;
    }

    case 'characters': {
      const { characters, identityHash, cinematicIdentitiesJson, IDENTITIES_FILE, IDENTITY_SOURCES } = await import('../engines/character/index.js');
      const sub = args.positional[0] ?? 'list';
      const file = path.join(paths.root, IDENTITIES_FILE);
      if (sub === 'export') {
        fs.writeFileSync(file, cinematicIdentitiesJson());
        console.log(`wrote ${IDENTITIES_FILE}`);
      } else if (sub === 'measure') {
        // reference measurements of every cinematic identity and of the generated bodies the committed specs name, on
        // their identity assets (Blender builds missing ones, one at a time); written to the committed file
        const { MEASUREMENTS_FILE, measure, measuredCharacters, specsWithBodies, writeMeasurements } = await import('../pipeline/reference-measurements.js');
        const { ensureGeneratedBodies } = await import('../pipeline/generated-bodies.js');
        const { loadRenderConfig } = await import('../core/config.js');
        const { findBlender } = await import('../engines/cycles/index.js');
        const { Logger } = await import('../core/logger.js');
        const log = new Logger('characters');
        const blender = findBlender(loadRenderConfig()).install;
        if (!blender) throw new Error('characters measure needs Blender (FAE_BLENDER)');
        for (const spec of specsWithBodies()) await ensureGeneratedBodies(spec, log);
        const measured = await measure(measuredCharacters(), blender.path, log);
        for (const [id, r] of Object.entries({ ...measured.characters, ...measured.generated }))
          console.log(`${id.padEnd(16)} shoulder ${r.metres.shoulderHeight} m  reach ${r.metres.reach} m  sole to ankle ${r.metres.foot?.ankleSole} m  (${r.asset})`);
        writeMeasurements(path.join(paths.root, MEASUREMENTS_FILE), measured);
        console.log(`wrote ${MEASUREMENTS_FILE}`);
      } else if (sub === 'check') {
        const { staleMeasurements, measuredCharacters, MEASUREMENTS_FILE } = await import('../pipeline/reference-measurements.js');
        const { identityAssetName } = await import('../engines/cycles/index.js');
        // the exported identities first: they are part of the build that is measured
        const ok = fs.existsSync(file) && fs.readFileSync(file, 'utf8') === cinematicIdentitiesJson();
        console.log(ok ? `${IDENTITIES_FILE} is up to date` : `${IDENTITIES_FILE} is out of date: run \`npm run fae -- characters export\``);
        if (!ok) process.exitCode = 1;
        const stale = staleMeasurements(identityAssetName, undefined, measuredCharacters());
        if (stale.length) {
          console.log(
            `${MEASUREMENTS_FILE} is out of date:\n${stale.map((l) => `  - ${l}`).join('\n')}\n` +
              `run \`npm run fae -- characters measure\` (needs Blender: about a minute per character) and commit the file. A change of a file ` +
              `that names the identity build (${IDENTITY_SOURCES.join(', ')} in src/engines/cycles/blender, the production Blender in ` +
              `config/blender.json) makes it stale, also when it comes in with a merge. Until then the validator plans these characters on ` +
              `an estimated foot and says so, and no run draws their cinematic bodies.`,
          );
          process.exitCode = 1;
        } else console.log(`${MEASUREMENTS_FILE} is up to date`);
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
      if (!id) throw new Error('usage: estimate <id> [--quality draft|preview|final] [--device=cpu|gpu] [--cycles]');
      // `--device gpu` (no `=`) once left `gpu` as an argument and estimated for the CPU without a word
      if (args.flags.has('device')) throw new Error('--device takes a value: --device=cpu or --device=gpu');
      const device = opt('device') ?? 'cpu';
      if (device !== 'cpu' && device !== 'gpu') throw new Error(`--device takes cpu or gpu, not "${device}"`);
      const spec = loadSpec(id);
      const { diskLine, estimateFilm, loadBenchmarks, measuredShots } = await import('../pipeline/estimate.js');
      const { cyclesEnabled } = await import('../core/config.js');
      const quality = qualityOpt();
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
      console.log(`disk (shot MP4s + Cycles frames): ${diskLine(e)}`);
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
      const { generateProject, generateStory } = await import('../engines/story/index.js');
      // titles already used by other files in the series (the generator penalises repeats)
      const usedTitles = fs
        .readdirSync(paths.projects)
        .filter((d) => d !== id && fs.existsSync(path.join(paths.projects, d, 'project.json')))
        .map((d) => JSON.parse(fs.readFileSync(path.join(paths.projects, d, 'project.json'), 'utf8')).title as string);
      const base = { id, topic, archiveNumber: Number(opt('archive') ?? 0) || undefined, seed: Number(opt('seed') ?? 0) || undefined, usedTitles };
      const r = flag('legacy') ? generateProject(base) : generateStory({ ...base, structure: opt('structure'), world: opt('world'), title: opt('title') });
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

    case 'retitle': {
      const id = positional[0];
      const title = opt('title');
      if (!id || !title) throw new Error('usage: retitle <id> --title "New Title" [--rename]');
      const { retitleMoveNote, retitleProject } = await import('../pipeline/identity.js');
      // a scratch projects tree (FAE_PROJECTS_DIR) is retitled there, never in the repository's projects/
      const scratch = scratchProjectsDir();
      const r = retitleProject(id, title, { rename: flag('rename'), projectsRoot: scratch });
      for (const c of r.changes) console.log(`  ${c}`);
      for (const m of r.moved) console.log(`  moved ${m}`);
      // the script hash is taken over the spec's content, so an approval still matches when no field changed
      if (!r.changes.length) console.log('  nothing to change');
      else console.log(`\n${r.id}: the spec changed, so its script needs a fresh approval (npm run fae -- approve ${r.id} script, by you).`);
      if (r.moved.length) console.log(retitleMoveNote(scratch));
      return;
    }

    case 'stills': {
      const [id, ...shots] = positional;
      const spec = loadSpec(id);
      const { renderStills } = await import('../engines/render/host/index.js');
      const { lookdevModels } = await import('../pipeline/identity-models.js');
      const reqs = shots.map((s) => ({ shotId: s.split(':')[0], time: Number(s.split(':')[1] ?? 1) }));
      // default preview; a given --quality goes through qualityOpt, which refuses an unknown name
      const quality = QUALITY[opt('quality') === undefined ? 'preview' : qualityOpt()];
      const log = new Logger('stills');
      const models = await lookdevModels(spec, log, { asProduction: flag('as-production'), shots: reqs.map((r) => r.shotId) });
      const files = await renderStills(spec, reqs, quality, path.join(paths.output, id, 'stills'), log, models);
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
      // an unknown name is refused as unknown (qualityArg); a known one other than draft or preview by this rule
      const q = qualityArg(opt('quality') ?? 'draft');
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
      await addReview(id, {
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
      console.log(`last film:           ${s.file ?? '—'}${s.quality ? ` (${s.quality})` : ''}${s.file && !fs.existsSync(resolveRecordedPath(s.file)) ? ' — file not in this container' : ''}`);
      console.log(`1 technical QC:      ${s.technical}`);
      console.log(`2 production:        ${s.production.state}${s.production.blockers.map((b) => `\n                       - ${b}`).join('')}`);
      console.log(`3 creative review:   ${s.creative.state}${s.creative.by ? ` (${s.creative.by}${s.creative.note ? `: ${s.creative.note}` : ''})` : ''}`);
      console.log(`4 final approval:    ${s.approval.state}${s.approval.by ? ` (${s.approval.by} ${s.approval.at})` : ''}`);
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

    default:
      console.log(HELP);
      throw new Error(`unknown command "${cmd}"`);
  }
}

main().catch((e) => {
  console.error(`\x1b[31merror:\x1b[0m ${(e as Error).message}`);
  process.exitCode = 1;
});
