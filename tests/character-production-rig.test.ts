/**
 * Rig compatibility before the render (brief §3.2 step 2, docs/production/CHARACTER_PIPELINE.md).
 *
 * The Blender modules that pose and dress a cinematic character address bones of the MakeHuman default skeleton by
 * name (`rig.pose.bones['upperarm01.L']`); a rig without one of them used to fail only inside Blender, in the middle of
 * a render. `PRODUCTION_RIG_BONES` is that set, and `rigIssues` checks a rig source against it before anything is built.
 *
 * The modules read are the ones a production run executes in Blender: the scripts of a Cycles shot (render_contract.py)
 * and of an identity model (identity_asset.py) and every module they import (`cyclesSourceFiles`, the closure the shot
 * cache key follows), among them acting, locomotion, pose, grip, costume and secondary. The parity-only modules that
 * render_contract.py loads by name (parity.py, pose_source.py) are not run by a production render.
 *
 * The set is derived from the Python sources here, so a bone added to one of those modules without adding it to the
 * list fails this test. What counts as an addressed bone:
 *  - every string literal that is a MakeHuman bone name, after expanding the side placeholder (`f'foot.{s}'` →
 *    foot.L, foot.R) and the finger and metacarpal digit placeholders (`f'finger{i}-{j}.{s}'`, `f'metacarpal{i}.{s}'`)
 *    over the digits the default skeleton has;
 *  - a bare name of a sided bone (`('upperarm01', 'upperarm02')` joined with `.{s}` later) stands for both sides;
 *  - names built entirely at run time (`f'{n}.{s}'`) contribute through the bare literals they are built from.
 * Name prefixes matched with `startswith` are left out: what stands in the call itself (the arms and the trunk that
 * acting.py keeps apart to find how far out an arm hangs), and two tables in costume.py, `ZONE_OF` and `ARM_BONES` (zone of
 * a vertex group, arm exclusion for straps). A missing bone there raises nothing, so the rig needs none of them.
 * So are lookups behind a membership test (`OPTIONAL`): identity_asset.py measures the eye height from the first of
 * `eye.L`, `eye01.L`, `eye.R` the rig has.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PRODUCTION_RIG_BONES, rigIssues } from '../src/engines/character/production-contract.js';
import { CYCLES_ENTRY, cyclesSourceFiles } from '../src/engines/cycles/fingerprint.js';

const BLENDER_DIR = path.join(import.meta.dirname, '..', 'src', 'engines', 'cycles', 'blender');
/** The Blender scripts a production run starts: a Cycles shot, an identity model (src/engines/cycles/identity-assets.ts). */
const PRODUCTION_ENTRIES = [CYCLES_ENTRY, 'identity_asset.py'];
/** Every Python module those scripts run (the scripts and what they import, transitively). */
export const RIG_MODULES = [...new Set(PRODUCTION_ENTRIES.flatMap((e) => cyclesSourceFiles(BLENDER_DIR, e)).filter((f) => f.endsWith('.py')))].sort();
/** Bone names looked up behind a membership test (`if name in rig.pose.bones`): a rig without them still builds. */
const OPTIONAL: Record<string, readonly string[]> = { 'identity_asset.py': ['eye.L', 'eye01.L', 'eye.R'] };
/** Literals that share a bone's name but are keys of the scene contract's locomotion frames (`e['root']`, `e['pelvis']`). */
const NOT_BONES: Record<string, readonly string[]> = { 'render_contract.py': ['root', 'pelvis'] };
const FIXTURE = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'motion', 'makehuman-rig.json'), 'utf8')) as { bones: string[] };

/** The single-line string literals of a Python source; comments and triple-quoted strings (docstrings) are skipped. */
export function pythonStringLiterals(src: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '#') {
      const nl = src.indexOf('\n', i);
      i = nl < 0 ? src.length : nl;
      continue;
    }
    if (c === '"' || c === "'") {
      const triple = c.repeat(3);
      if (src.startsWith(triple, i)) {
        const end = src.indexOf(triple, i + 3);
        i = end < 0 ? src.length : end + 3;
        continue;
      }
      let j = i + 1;
      let s = '';
      while (j < src.length && src[j] !== c && src[j] !== '\n') {
        if (src[j] === '\\') {
          s += src[j + 1] ?? '';
          j += 2;
          continue;
        }
        s += src[j++];
      }
      out.push(s);
      i = j + 1;
      continue;
    }
    i++;
  }
  return out;
}

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, k) => String(a + k));
/** Placeholders of the default skeleton's numbered families, and the digits each takes there. */
const DIGIT_PLACEHOLDERS: Array<[RegExp, string[]]> = [
  [/(?<=^finger)\{\w+\}/, range(1, 5)],
  [/(?<=^finger\d-)\{\w+\}/, range(1, 3)],
  [/(?<=^metacarpal)\{\w+\}/, range(1, 4)],
  [/\.\{\w+\}$/, ['.L', '.R']],
];
/** MakeHuman default-skeleton names: a sided bone written without its side, and the unsided bones. */
const SIDED_BASE = /^(pelvis|breast|clavicle|shoulder0\d|upperarm0\d|lowerarm0\d|wrist|metacarpal\d|finger\d-\d|upperleg0\d|lowerleg0\d|foot|toe\d-\d|eye)$/;
const UNSIDED = /^(root|head|jaw|neck0\d|spine0\d|special0\d|tongue0\d|oris0\d)$/;
const WITH_SIDE = /^[a-z]+\d*(-\d+)?\.[LR]$/;

/** The bone names one string literal addresses (empty when it is not a bone name). */
export function boneNamesOf(literal: string): string[] {
  let names = [literal];
  for (const [re, values] of DIGIT_PLACEHOLDERS) names = names.flatMap((n) => (re.test(n) ? values.map((v) => n.replace(re, v)) : [n]));
  return names.flatMap((n) => {
    if (n.includes('{')) return []; // built at run time from other literals
    if (WITH_SIDE.test(n) || UNSIDED.test(n)) return [n];
    if (SIDED_BASE.test(n)) return [`${n}.L`, `${n}.R`];
    return [];
  });
}

/** costume.py without its two prefix tables (see the header); throws when either is no longer where it was. */
export function withoutPrefixTables(costume: string): string {
  const zone = /^ZONE_OF = \[\n(?:.*\n)*?\]\n/m;
  const arm = /^ARM_BONES = \(.*\)\n/m;
  if (!zone.test(costume) || !arm.test(costume)) throw new Error('costume.py: ZONE_OF or ARM_BONES moved; update tests/character-production-rig.test.ts');
  return costume.replace(zone, '').replace(arm, '');
}

/** A Python source without the arguments of its `startswith` calls: prefixes, not names. A call in the arguments stays. */
export const withoutPrefixCalls = (src: string): string => src.replace(/\.startswith\((?:\([^()]*\)|[^()]*)\)/g, '.startswith()');

/** Every bone the given Python sources address (their optional lookups left out). */
export function addressedBones(sources: Record<string, string>): string[] {
  const out = new Set<string>();
  for (const [file, src] of Object.entries(sources)) {
    const text = withoutPrefixCalls(file === 'costume.py' ? withoutPrefixTables(src) : src);
    for (const lit of pythonStringLiterals(text)) for (const b of NOT_BONES[file]?.includes(lit) ? [] : boneNamesOf(lit)) if (!OPTIONAL[file]?.includes(b)) out.add(b);
  }
  return [...out].sort();
}

const sources = () => Object.fromEntries(RIG_MODULES.map((f) => [f, fs.readFileSync(path.join(BLENDER_DIR, f), 'utf8')]));

describe('character production: the bones the Blender modules address', () => {
  it('the modules read are every module a Cycles shot or an identity model runs in Blender, not the parity-only ones', () => {
    for (const m of ['render_contract.py', 'identity_asset.py', 'builder.py', 'mh.py', 'acting.py', 'locomotion.py', 'legs.py', 'pose.py', 'grip.py', 'costume.py', 'secondary.py'])
      expect(RIG_MODULES, m).toContain(m);
    expect(RIG_MODULES).not.toContain('parity.py');
    expect(RIG_MODULES).not.toContain('pose_source.py');
    // an optional lookup is optional in the source: identity_asset.py tries each eye bone behind a membership test
    const ident = fs.readFileSync(path.join(BLENDER_DIR, 'identity_asset.py'), 'utf8');
    expect(ident).toMatch(/for name in \('eye\.L', 'eye01\.L', 'eye\.R'\):\n\s+if name in rig\.pose\.bones:/);
  });

  it('PRODUCTION_RIG_BONES is exactly the set those modules address', () => {
    const addressed = addressedBones(sources());
    expect(addressed.length).toBeGreaterThan(60);
    expect(
      addressed.filter((b) => !PRODUCTION_RIG_BONES.includes(b)),
      'addressed in Python, missing from PRODUCTION_RIG_BONES',
    ).toEqual([]);
    expect(
      PRODUCTION_RIG_BONES.filter((b) => !addressed.includes(b)),
      'listed but no longer addressed',
    ).toEqual([]);
    expect([...PRODUCTION_RIG_BONES]).toEqual([...PRODUCTION_RIG_BONES].sort());
    expect(Object.isFrozen(PRODUCTION_RIG_BONES)).toBe(true);
  });

  it('every listed bone is a bone of the MakeHuman default skeleton (the rig of both the macro build and generated bodies)', () => {
    expect(FIXTURE.bones).toHaveLength(163);
    expect(PRODUCTION_RIG_BONES.filter((b) => !FIXTURE.bones.includes(b))).toEqual([]);
  });

  it('the extraction reads literals, sides and digit placeholders as the modules write them', () => {
    expect(pythonStringLiterals(`a = rig.pose.bones[f'upperarm01.{s}']  # 'toe1-1.L' in a comment\n"""doc 'spine01'"""\nb = "neck01"`)).toEqual(['upperarm01.{s}', 'neck01']);
    expect(boneNamesOf('upperarm01.{s}')).toEqual(['upperarm01.L', 'upperarm01.R']);
    expect(boneNamesOf('finger{i}-{j}.{s}')).toHaveLength(30);
    expect(boneNamesOf('metacarpal{i}.{s}')).toEqual(['metacarpal1.L', 'metacarpal1.R', 'metacarpal2.L', 'metacarpal2.R', 'metacarpal3.L', 'metacarpal3.R', 'metacarpal4.L', 'metacarpal4.R']);
    expect(boneNamesOf('lowerleg02')).toEqual(['lowerleg02.L', 'lowerleg02.R']);
    expect(boneNamesOf('spine05')).toEqual(['spine05']);
    expect(boneNamesOf('{n}.{s}')).toEqual([]);
    for (const notABone of ['Tablet', 'torso', 'helmet-visor', 'finger{i}', 'IK', 'L']) expect(boneNamesOf(notABone), notABone).toEqual([]);
  });

  it('a prefix in a startswith call is no bone, the name the call is made on and one looked up after it are', () => {
    const module = `if bone.startswith(('root', 'pelvis')) or n.startswith('breast'):\n    b = pb['spine05']\npb['neck01'].name.startswith(pick('head'))`;
    expect(addressedBones({ 'x.py': module })).toEqual(['head', 'neck01', 'spine05']);
  });

  it('negative control: a bone added to a module is caught, whether it exists in the rig or not', () => {
    const src = sources();
    for (const file of ['acting.py', 'render_contract.py', 'identity_asset.py'])
      for (const added of [`rig.pose.bones['upperarm03.L']`, `rig.pose.bones[f'toe1-1.{s}']`, `pose.rot(rig, 'neck09', (0, 0, 1), 3)`]) {
        const changed = { ...src, [file]: `${src[file]}\n${added}\n` };
        const extra = addressedBones(changed).filter((b) => !PRODUCTION_RIG_BONES.includes(b));
        expect(extra.length, `${file}: ${added}`).toBeGreaterThan(0);
      }
    // an optional name is optional only in the module that guards it
    expect(addressedBones({ ...src, 'render_contract.py': `${src['render_contract.py']}\nrig.pose.bones['eye.L']\n` })).toContain('eye.L');
    // and a prefix table edited into a name list is not silently ignored
    expect(() => withoutPrefixTables(src['costume.py'].replace('ZONE_OF = [', 'ZONES = ['))).toThrow(/ZONE_OF or ARM_BONES moved/);
  });
});

describe('character production: rigIssues', () => {
  it('passes the default skeleton and names each missing bone', () => {
    expect(rigIssues(FIXTURE.bones)).toEqual([]);
    expect(rigIssues(FIXTURE.bones.filter((b) => b !== 'lowerarm02.L'))).toEqual([{ code: 'missing-bone', bone: 'lowerarm02.L' }]);
    const two = rigIssues(FIXTURE.bones.filter((b) => b !== 'spine05' && b !== 'foot.R'));
    expect(two.map((i) => i.bone)).toEqual(['foot.R', 'spine05']);
    // bones the modules do not address may be missing: a rig with no toe bones but the MTP one (legs.py's toe3-1, whose
    // head is the joint the plan bends the toes about) still builds; without that one it is refused
    expect(rigIssues(FIXTURE.bones.filter((b) => !b.startsWith('toe') || b.startsWith('toe3-1.')))).toEqual([]);
    expect(rigIssues(FIXTURE.bones.filter((b) => !b.startsWith('toe'))).map((i) => i.bone)).toEqual(['toe3-1.L', 'toe3-1.R']);
    expect(rigIssues([])).toHaveLength(PRODUCTION_RIG_BONES.length);
  });
});
