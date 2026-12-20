// Importing blender/head_export.py (Blender's script of the character detail engine) loads the character engine's
// vertex_labels.py, its one repository import: from that folder only, which is on sys.path only for that import. Run
// with the system Python and stand-ins for Blender's bpy and mathutils (the import builds nothing); skipped without
// python3.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = path.join(import.meta.dirname, '..');
const HEAD_DIR = path.join(ROOT, 'src/engines/character-detail/blender');
const LABELS_DIR = path.join(ROOT, 'src/engines/character/generation/blender');
const python = spawnSync('python3', ['--version']).status === 0 ? 'python3' : undefined;
const stubs = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-head-export-import-'));
afterAll(() => fs.rmSync(stubs, { recursive: true, force: true }));
fs.writeFileSync(path.join(stubs, 'bpy.py'), '');
fs.writeFileSync(path.join(stubs, 'mathutils.py'), 'Euler = Vector = object\n');
fs.writeFileSync(path.join(stubs, 'vertex_labels.py'), 'def dominant_labels(*a, **k):\n    return "other"\n');

/** Import head_export in a fresh Python (after `before`) and report where its skin labels come from. */
const importHeadExport = (before: string) => {
  const script = [
    'import json, os, sys',
    `sys.path[:0] = ${JSON.stringify([stubs, HEAD_DIR])}`,
    before,
    'try:',
    '    import head_export as hx',
    '    out = {"labels": os.path.realpath(sys.modules[hx.dominant_labels.__module__].__file__), "onPath": [p for p in sys.path if os.path.realpath(p) == os.path.realpath(sys.argv[1])]}',
    'except ImportError as e:',
    '    out = {"error": str(e)}',
    'print(json.dumps(out))',
  ].join('\n');
  // -B: -I ignores PYTHONDONTWRITEBYTECODE, and the imports would leave head_export's and vertex_labels' bytecode in the
  // source tree
  const r = spawnSync(python!, ['-I', '-B', '-c', script, LABELS_DIR], { encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(r.stdout.trim().split('\n').at(-1)!) as { labels?: string; onPath?: string[]; error?: string };
};

describe.skipIf(!python)('head_export.py imports the character engine’s vertex_labels.py', () => {
  it('from the character engine’s folder, which it takes off sys.path again', () => {
    // a vertex_labels module on sys.path (here the stand-in folder) does not win, and the folder is not left on sys.path
    expect(importHeadExport('')).toEqual({ labels: fs.realpathSync(path.join(LABELS_DIR, 'vertex_labels.py')), onPath: [] });
  });

  it('and fails, rather than label skin with other code, when another vertex_labels was imported before it', () => {
    const r = importHeadExport('import vertex_labels');
    expect(r.error).toMatch(/^vertex_labels was loaded from .*fae-head-export-import-.*vertex_labels\.py, not from .*character\/generation\/blender$/);
  });
});
