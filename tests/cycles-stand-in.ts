/**
 * A stand-in for Blender for the Cycles backend's tests (tests/cycles-diagnostics.test.ts, tests/cycles-abort.test.ts):
 * an executable that speaks render_contract.py's protocol. Started as
 * `blender -b … --python render_contract.py -- scene.json frames/ report.json [f,f,…]`, it prints `FAE_BUILD`, writes
 * each frame as an 8-bit RGB PNG of the size Blender would render (the contract's size times the profile's
 * resolutionScale, as render_contract.py `configure` computes it), prints `FAE_FRAME <f>` once the frame is written,
 * then writes report.json and prints `FAE_DONE`.
 *
 * Each test sets what it does next (`set`): a pause after every frame, and whether it ignores SIGTERM (a Blender that
 * does not stop when asked). It records the pid of every start and the frame list it was started with.
 */
import fs from 'node:fs';
import path from 'node:path';

const SCRIPT = String.raw`
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
const ctlFile = process.argv[2];
const [sceneFile, framesDir, reportFile, list] = process.argv.slice(process.argv.indexOf('--') + 1);
const ctl = JSON.parse(fs.readFileSync(ctlFile, 'utf8'));
const contract = JSON.parse(fs.readFileSync(sceneFile, 'utf8'));
const todo = list ? list.split(',').map(Number) : Array.from({ length: contract.frames }, (_, i) => i);
fs.appendFileSync(ctl.calls, JSON.stringify({ pid: process.pid, frames: todo }) + '\n');
if (ctl.ignoreTerm) process.on('SIGTERM', () => console.log('stand-in: SIGTERM ignored'));
const even = (x) => Math.max(2, Math.round((x * contract.profile.spec.resolutionScale) / 2) * 2);
const [w, h] = [even(contract.width), even(contract.height)];
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
};
const png = (picture) => {
  const stride = w * 3 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = y * stride + 1 + x * 3;
      raw[o] = (x * 7 + picture * 31) & 255;
      raw[o + 1] = (y * 5 + picture * 17) & 255;
      raw[o + 2] = (picture * 13) & 255;
      if (ctl.grey !== undefined) raw.fill(ctl.grey, o, o + 3);
    }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
};
console.log('FAE_BUILD 0.1s device=CPU ' + w + 'x' + h);
fs.mkdirSync(framesDir, { recursive: true });
for (const f of todo) {
  fs.writeFileSync(path.join(framesDir, 'f' + String(f).padStart(4, '0') + '.png'), png(f));
  console.log('FAE_FRAME ' + f + ' 0.01s');
  if (ctl.pauseMs) await new Promise((r) => setTimeout(r, ctl.pauseMs));
}
fs.writeFileSync(reportFile, JSON.stringify({ device: 'CPU', blender: '5.0.1', samples: 1, width: w, height: h, buildSeconds: 0.1, frameSeconds: todo.map(() => 0.01), identities: {}, contactMaxMm: null, warnings: [] }));
console.log('FAE_DONE');
`;

export interface StandInControl {
  /** pause after each written frame, ms (a slow render an abort can catch between frames) */
  pauseMs?: number;
  /** ignore SIGTERM, so only SIGKILL ends it */
  ignoreTerm?: boolean;
  /** every pixel of every frame has this grey value (0–255), in place of a pattern that differs per frame */
  grey?: number;
}

export interface StandInBlender {
  /** the executable to give renderShotCycles / runBlender as Blender */
  bin: string;
  /** what the next starts do; forgets the starts so far */
  set(ctl?: StandInControl): void;
  /** the starts since the last `set`: pid and the frames it was asked for */
  calls(): Array<{ pid: number; frames: number[] }>;
}

/** Install a stand-in Blender in `dir` (created). */
export function standInBlender(dir: string): StandInBlender {
  fs.mkdirSync(dir, { recursive: true });
  const script = path.join(dir, 'stand-in-blender.mjs');
  const ctlFile = path.join(dir, 'ctl.json');
  const callsFile = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(script, SCRIPT);
  const bin = path.join(dir, 'blender');
  // exec: the stand-in is the process runBlender started (its signals reach it, not a shell around it)
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${script}" "${ctlFile}" "$@"\n`, { mode: 0o755 });
  const set = (ctl: StandInControl = {}) => {
    fs.writeFileSync(ctlFile, JSON.stringify({ calls: callsFile, ...ctl }));
    fs.rmSync(callsFile, { force: true });
  };
  set();
  const calls = () =>
    fs.existsSync(callsFile)
      ? fs
          .readFileSync(callsFile, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as { pid: number; frames: number[] })
      : [];
  return { bin, set, calls };
}

/** Is process `pid` still there (signal 0: no signal is sent, only the check)? */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}
