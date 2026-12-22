/**
 * The rig export reader (src/engines/deformation/rig-export.ts) on a small synthetic export: what it returns, and
 * every kind of file it refuses. The real exports need Blender (tests/deformation-c10.test.ts). And, everywhere with
 * python3, the function of blender/rig_tool.py that writes the two files: what a stopped export leaves behind.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { RIG_EXPORT_SCHEMA, readRigExport } from '../src/engines/deformation/index.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-rig-export-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Two bones and a square, as rig_tool.py writes them. */
function manifest() {
  const blobs: Buffer[] = [];
  const add = (name: string, dtype: 'float64' | 'int32', shape: number[], first: number) => {
    const n = shape.reduce((a, b) => a * b, 1);
    const values = Array.from({ length: n }, (_, i) => first + i);
    const offset = blobs.reduce((a, b) => a + b.length, 0);
    blobs.push(Buffer.from((dtype === 'int32' ? Int32Array.from(values) : Float64Array.from(values)).buffer));
    return { name, dtype, shape, offset };
  };
  const body = (key: string, first: number) => ({
    vertices: 4,
    maxInfluences: 2,
    bones: ['root', 'head'],
    parents: [-1, 0],
    rigWorld: [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => (r === c ? 1 : 0))),
    restMatrices: add(`${key}.rest`, 'float64', [2, 4, 4], first),
    bind: add(`${key}.bind`, 'float64', [4, 3], first + 100),
    weightIndex: add(`${key}.wi`, 'int32', [4, 2], first + 200),
    weightValue: add(`${key}.ww`, 'float64', [4, 2], first + 300),
    faces: [[0, 1, 2, 3]],
    triangles: 2,
    poses: {
      sit: { boneMatrices: add(`${key}.m`, 'float64', [2, 4, 4], first + 400), dqs: add(`${key}.dqs`, 'float64', [4, 3], first + 500), lbs: add(`${key}.lbs`, 'float64', [4, 3], first + 600) },
    },
    c10: { sit: { foldedFaces: 0 } },
    geometryHash: key === 'generated' ? 'abc' : null,
  });
  const bodies = { reference: body('reference', 1000), generated: body('generated', 0) };
  const json = { schema: RIG_EXPORT_SCHEMA as string, request: 'r', generatorVersion: '1.5.0', blender: '5.0.1', labels: ['root', 'head', 'head', '-'], geometryHashStored: 'abc', bodies };
  return { json, bin: Buffer.concat(blobs) };
}

let n = 0;
function write(change: (m: ReturnType<typeof manifest>) => void = () => {}): string {
  const m = manifest();
  change(m);
  const dir = path.join(tmp, String(n++));
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'rig.json'), JSON.stringify(m.json));
  fs.writeFileSync(path.join(dir, 'rig.bin'), m.bin);
  return dir;
}

describe('readRigExport', () => {
  it('reads both bodies, every array from its own place in rig.bin', () => {
    const ex = readRigExport(write());
    expect(ex).toMatchObject({ schema: RIG_EXPORT_SCHEMA, id: 'r', generatorVersion: '1.5.0', geometryHashStored: 'abc', labels: ['root', 'head', 'head', '-'] });
    expect(ex.generated.rig).toMatchObject({ bones: ['root', 'head'], parents: [-1, 0] });
    expect([...ex.generated.rig.rest].slice(0, 3)).toEqual([0, 1, 2]);
    expect([...ex.generated.weights.index]).toEqual([200, 201, 202, 203, 204, 205, 206, 207]);
    expect(ex.generated.weights.stride).toBe(2);
    expect([...ex.generated.poses.sit.blenderLbs].at(-1)).toBe(611);
    expect([...ex.reference.bind]).toEqual(Array.from({ length: 12 }, (_, i) => 1100 + i));
    expect([ex.generated.geometryHash, ex.reference.geometryHash, ex.generated.rigWorldIdentity]).toEqual(['abc', null, true]);
  });

  it.each<[string, RegExp, (m: ReturnType<typeof manifest>) => void]>([
    ['another schema', /schema: Invalid input: expected "fae\.deformation\.rig-export\/1"/, (m) => (m.json.schema = 'fae.deformation.rig-export/2')],
    ['no schema', /schema: /, (m) => delete (m.json as Partial<typeof m.json>).schema],
    ['no generated body', /bodies\.generated: /, (m) => delete (m.json.bodies as Partial<typeof m.json.bodies>).generated],
    ['a body without its bind positions', /bodies\.reference\.bind: /, (m) => delete (m.json.bodies.reference as Partial<typeof m.json.bodies.reference>).bind],
    ['an array of another type', /bodies\.generated\.weightIndex\.dtype: /, (m) => (m.json.bodies.generated.weightIndex.dtype = 'float64')],
    ['a truncated rig.bin', /bodies\.generated\.poses\.sit\.lbs: bytes \d+ to \d+ are outside rig\.bin \(\d+ bytes\)$/, (m) => (m.bin = m.bin.subarray(0, m.bin.length - 8))],
    ['an array past the end of rig.bin', /bodies\.reference\.bind: bytes 1000000 to 1000096 are outside rig\.bin/, (m) => (m.json.bodies.reference.bind.offset = 1_000_000)],
    ['an array of another size', /bodies\.generated\.bind: shape \[3, 3\], expected \[4, 3\]/, (m) => (m.json.bodies.generated.bind.shape = [3, 3])],
    ['a bone without a parent entry', /bodies\.generated\.parents: 1 entries for 2 bones/, (m) => m.json.bodies.generated.parents.pop()],
  ])('refuses %s, naming the file and the problem', (_, problem, change) => {
    const dir = write(change);
    expect(() => readRigExport(dir)).toThrow(problem);
    expect(() => readRigExport(dir)).toThrow(path.join(dir, 'rig.json'));
  });

  it.each<[string, (text: string) => string]>([
    ['cut off', (text) => text.slice(0, text.length / 2)],
    ['empty', () => ''],
  ])('refuses a rig.json that is %s, naming the file', (_, change) => {
    const dir = write();
    const file = path.join(dir, 'rig.json');
    fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8')));
    expect(() => readRigExport(dir)).toThrow(`${file} is not a rig export (${RIG_EXPORT_SCHEMA}): not JSON: `);
  });
});

/** rig_tool.py builds a body as soon as Blender runs it, so only its write_export() is taken from it, by name. */
const WRITE_EXPORT = `
import ast, json, os, sys
tool, source, out, stops = sys.argv[1:5]
fn = next(n for n in ast.parse(open(tool).read()).body if isinstance(n, ast.FunctionDef) and n.name == 'write_export')
scope = {'json': json, 'os': os}
exec(compile(ast.Module([fn], []), tool, 'exec'), scope)
manifest = json.load(open(os.path.join(source, 'rig.json')))
if stops == 'yes':
    manifest['seconds'] = object()  # json.dump stops at this last field, with the rest of the file written
scope['write_export'](out, [open(os.path.join(source, 'rig.bin'), 'rb').read()], manifest)
`;
const RIG_TOOL = path.join(import.meta.dirname, '../src/engines/deformation/blender/rig_tool.py');
const writeExport = (source: string, out: string, stops: 'yes' | 'no') => spawnSync('python3', ['-c', WRITE_EXPORT, RIG_TOOL, source, out, stops], { encoding: 'utf8' });

describe.skipIf(spawnSync('python3', ['--version']).status !== 0)('write_export of blender/rig_tool.py', () => {
  it('writes an export that the reader accepts, also over an earlier one', () => {
    const source = write();
    const out = path.join(tmp, 'written');
    fs.mkdirSync(out);
    for (let i = 0; i < 2; i++) expect(writeExport(source, out, 'no')).toMatchObject({ status: 0, stderr: '' });
    expect(readRigExport(out)).toEqual(readRigExport(source));
    expect(fs.readdirSync(out).sort()).toEqual(['rig.bin', 'rig.json']);
  });

  it('leaves no rig.json when it stops, neither half of the new one nor the earlier one beside a new rig.bin', () => {
    const out = write();
    const r = writeExport(write(), out, 'yes');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('TypeError: Object of type object is not JSON serializable');
    expect(fs.existsSync(path.join(out, 'rig.json'))).toBe(false);
  });
});
