// The `fae` command modules (src/cli/commands/*.ts, src/cli/command.ts): every module is discovered, the help text
// lists each of them in its section, produce/render parse --frames and --audio into run options, and `stills` refuses an
// unknown --quality.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseArgs } from '../src/cli/args.js';
import { COMMANDS_DIR, HELP_SECTIONS, buildHelp, commandFiles, discoverCommands } from '../src/cli/command.js';
import { audioOpt, framesOpt, runExitCode } from '../src/cli/commands/_run.js';

const REPO = path.join(import.meta.dirname, '..');

describe('fae command modules', () => {
  it('discovers every command module (and no `_` helper), each named after its file', async () => {
    const files = fs.readdirSync(COMMANDS_DIR).filter((f) => f.endsWith('.ts') && !f.startsWith('_'));
    expect(files.sort()).toEqual([
      'approve.ts',
      'cancel.ts',
      'catalogue.ts',
      'clean.ts',
      'deliver.ts',
      'frames.ts',
      'preflight.ts',
      'produce.ts',
      'queue.ts',
      'render.ts',
      'resume.ts',
      'retire.ts',
      'status.ts',
    ]);
    expect(commandFiles().map((f) => path.basename(f))).toEqual(files.sort());
    const commands = await discoverCommands();
    expect([...commands.keys()].sort()).toEqual(files.map((f) => f.replace(/\.ts$/, '')).sort());
    for (const c of commands.values()) {
      expect(HELP_SECTIONS).toContain(c.section);
      expect(c.usage.startsWith(`  ${c.name} `)).toBe(true);
    }
  });

  it('lists every discovered command in the help text, in its section', async () => {
    const commands = await discoverCommands();
    const help = buildHelp('HEAD\n', [...commands.values()], 'TAIL\n');
    for (const c of commands.values()) {
      expect(help).toContain(c.usage);
      const section = help.lastIndexOf(`\n${c.section}\n`, help.indexOf(c.usage));
      expect(section).toBeGreaterThan(-1);
      // no other section header between its section and its lines
      for (const other of HELP_SECTIONS.filter((s) => s !== c.section)) {
        const at = help.indexOf(`\n${other}\n`, section + 1);
        expect(at === -1 || at > help.indexOf(c.usage)).toBe(true);
      }
    }
  });

  it('prints the help with every command and the stages; an unknown command prints it and fails', () => {
    const tsx = path.join(REPO, 'node_modules', '.bin', 'tsx');
    const help = spawnSync(tsx, [path.join(REPO, 'src', 'cli', 'main.ts'), 'help'], { encoding: 'utf8' });
    expect(help.status).toBe(0);
    for (const name of ['produce', 'render', 'deliver', 'approve', 'status', 'queue', 'cancel', 'resume', 'retire', 'new', 'validate', 'review', 'models', 'config'])
      expect(help.stdout).toMatch(new RegExp(`^  ${name} `, 'm'));
    expect(help.stdout).toContain('Stages: validate → script-approval → preflight → bodies → runtime → framing → render → audio → captions → compose → qc → register → film-approval');
    const unknown = spawnSync(tsx, [path.join(REPO, 'src', 'cli', 'main.ts'), 'no-such-command'], { encoding: 'utf8' });
    expect(unknown.status).toBe(1);
    expect(unknown.stdout).toContain('Usage: npm run fae -- <command> [options]');
    expect(unknown.stderr).toContain('unknown command "no-such-command"');
  }, 120_000);

  it('produce, render and resume exit 1 when the run failed, was interrupted or was cancelled', () => {
    // a full disk ends a run interrupted and a cancel request ends it cancelled: a CI step that renders must not pass
    const statuses = ['succeeded', 'awaiting-approval', 'stopped', 'failed', 'interrupted', 'cancelled'] as const;
    expect(Object.fromEntries(statuses.map((s) => [s, runExitCode(s)]))).toEqual({ succeeded: 0, 'awaiting-approval': 0, stopped: 0, failed: 1, interrupted: 1, cancelled: 1 });
    for (const f of ['produce.ts', 'render.ts', 'resume.ts']) {
      const src = fs.readFileSync(path.join(COMMANDS_DIR, f), 'utf8');
      expect(src.match(/process\.exitCode = [^;]*;/g), f).toEqual(['process.exitCode = runExitCode(res.status);']);
    }
  });

  it('parses --frames and --audio for produce and render', () => {
    const a = (...argv: string[]) => parseArgs(['produce', 'x', ...argv]);
    expect(framesOpt(a(), false)).toEqual({});
    expect(framesOpt(a('--frames', 'png'), false)).toEqual({ frames: 'png' });
    expect(framesOpt(a('--frames=none'), false)).toEqual({ frames: 'none' });
    expect(() => framesOpt(a('--frames', '40-47'), false)).toThrow(/for `render --shot S` only/);
    expect(() => framesOpt(a('--frames', 'jpg'), false)).toThrow(/--frames takes png, none/);
    expect(framesOpt(a('--frames', '40-47'), { shots: ['S05'] })).toEqual({ frameRange: { first: 40, last: 47 } });
    expect(() => framesOpt(a('--frames', '40-47'), { shots: ['S05', 'S06'] })).toThrow(/exactly one shot/);
    expect(() => framesOpt(a('--frames', '40-47'), {})).toThrow(/exactly one shot/);
    expect(() => framesOpt(a('--frames', '47-40'), { shots: ['S05'] })).toThrow(/first frame comes after the last/);
    expect(audioOpt(a())).toBeUndefined();
    expect(audioOpt(a('--audio', 'none'))).toBe('none');
    expect(audioOpt(a('--audio', 'mix'))).toBe('mix');
    expect(() => audioOpt(a('--audio', 'loud'))).toThrow(/--audio takes mix or none/);
    // a value option: the value is not taken for the project id
    expect(a('--frames', 'png').positional).toEqual(['x']);
  });

  // Regression (Graphify review of pull request 7, G7-40): `stills` indexed QUALITY with the raw --quality value, so an
  // unknown name passed undefined to renderStills. It built the runtime, launched Chromium, failed with "Cannot read
  // properties of undefined (reading 'width')" and then did not exit, as the browser it had launched was left open.
  it('stills refuses an unknown --quality before it renders, naming the qualities', () => {
    const id = 'testbed-tablet-grip';
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-stills-quality-'));
    try {
      fs.mkdirSync(path.join(root, 'projects', id), { recursive: true });
      fs.copyFileSync(path.join(REPO, 'testbeds', id, 'project.json'), path.join(root, 'projects', id, 'project.json'));
      const tsx = path.join(REPO, 'node_modules', '.bin', 'tsx');
      const r = spawnSync(tsx, [path.join(REPO, 'src', 'cli', 'main.ts'), 'stills', id, 'S01:1', '--quality=bogus'], {
        encoding: 'utf8',
        timeout: 30_000,
        env: { ...process.env, FAE_PROJECTS_DIR: path.join(root, 'projects'), FAE_OUTPUT_DIR: path.join(root, 'output') },
      });
      expect(r.stderr).toContain('unknown quality "bogus" (draft, preview, high, final)');
      expect(r.status).toBe(1);
      expect(fs.existsSync(path.join(root, 'output', id, 'stills'))).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});
