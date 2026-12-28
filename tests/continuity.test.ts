// Continuity across shots (src/pipeline/continuity.ts, docs/production/CONTINUITY.md): the facts and the listed changes
// of small specs built from testbed-production-film, the designed facts of that testbed, the invariants and the state
// across cuts from synthetic records, the check (pass or fail, never warn), and ARCHIVE 001–003 read from their spec
// files (nothing rendered). Pure, apart from child processes: four runs of the CLI without --resolve (text, --json, an
// unknown project, an unknown option) and one computation of the facts under another locale, from a temporary spec file
// that the test removes.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { castCharacter, characters, identityHash } from '../src/engines/character/index.js';
import { productionPlan } from '../src/pipeline/production-plan.js';
import {
  CHANGE_KINDS,
  CHANGE_SCOPE,
  CONTINUITY_FACTS_SCHEMA,
  CONTINUITY_LIMITS,
  continuityCheck,
  continuityFacts,
  drawnIdentities,
  headingDifferenceDeg,
  resolvedContinuity,
  resolveShots,
  runRecords,
  type ContinuityChange,
  type ContinuityFacts,
  type ContinuitySession,
  type ResolvedShotRecord,
} from '../src/pipeline/continuity.js';
import { withOwnSession } from './runtime-test-session.js';

const REPO = path.join(import.meta.dirname, '..');
type Raw = Record<string, any>;
const read = (file: string): Raw => JSON.parse(fs.readFileSync(path.join(REPO, file), 'utf8'));
const FILM = 'testbeds/testbed-production-film/project.json';
const ARCHIVES = ['archive-001-the-last-signal', 'archive-002-the-unsent-reply', 'archive-003-the-third-signature'];

const specOf = (raw: Raw): ProductionSpec => parseProductionSpec(structuredClone(raw));
const factsOf = (raw: Raw, quality = 'draft', cyclesEnabled = false): ContinuityFacts => {
  const spec = specOf(raw);
  return continuityFacts(spec, productionPlan(spec, { quality, cyclesEnabled }));
};

/**
 * A film of `n` shots, each a copy of testbed-production-film's S01 with the researcher alone (the control centre,
 * operations light, lab-clean look, a static camera, cut out, no track), then `edit(shot, i)` applied to each.
 */
function film(n: number, edit: (shot: Raw, i: number) => void = () => undefined): Raw {
  const raw = read(FILM);
  const base = structuredClone(raw.shots[0]);
  base.characters = base.characters.filter((c: Raw) => c.cast === 'researcher');
  base.narration = [];
  raw.shots = Array.from({ length: n }, (_, i) => {
    const s = structuredClone(base);
    s.id = `S0${i + 1}`;
    edit(s, i);
    return s;
  });
  return raw;
}
const researcher = (s: Raw) => s.characters.find((c: Raw) => c.cast === 'researcher');
const brief = (c: ContinuityChange) => `${c.shot}<${c.previousShot} ${c.kind}${c.cast ? ` ${c.cast}` : ''}${c.control ? ` ${c.control}` : ''} ${c.from}->${c.to}${c.review ? ' review' : ''}`;

describe('continuity facts: what is listed, compared across what', () => {
  it('a three-shot sequence with one cast member and nothing changed lists no change and passes', () => {
    const f = factsOf(film(3));
    expect(f.schema).toBe(CONTINUITY_FACTS_SCHEMA);
    expect(f.scenes.map((s) => s.shots)).toEqual([['S01', 'S02', 'S03']]);
    expect(f.sequences).toEqual([{ id: 'S01-S03', scene: 'control-center#1', shots: ['S01', 'S02', 'S03'] }]);
    expect(f.changes).toEqual([]);
    expect(f.counts).toEqual({ changes: 0, review: 0, byKind: {} });
    const check = continuityCheck(f);
    expect(check.status).toBe('pass');
    expect(check.id).toBe('continuity');
  });

  it('a held tablet that disappears inside a sequence is one equipment change with both values, for review', () => {
    const f = factsOf(
      film(3, (s, i) => {
        if (i === 2) Object.assign(researcher(s), { holding: 'none', grip: undefined });
      }),
    );
    expect(f.changes.map(brief)).toEqual(['S03<S02 cast.holding researcher tablet->none review', 'S03<S02 cast.grip researcher carry->null']);
    expect(f.changes[0]).toMatchObject({ within: 'S01-S03', review: true });
    expect(f.changes[0].note).toMatch(/tablet disappears/);
    expect(f.counts.review).toBe(1);
    // it informs a person; it moves no verdict
    expect(continuityCheck(f).status).toBe('pass');
  });

  it('a cast member is compared with their previous appearance in the sequence, skipping a shot without them', () => {
    const f = factsOf(
      film(3, (s, i) => {
        if (i === 1) s.characters = [];
        if (i === 2) researcher(s).holding = 'none';
      }),
    );
    expect(f.changes.filter((c) => c.kind === 'cast.holding').map(brief)).toEqual(['S03<S01 cast.holding researcher tablet->none review']);
  });

  it('a lighting preset change inside a scene is listed; an exposure step above 0.3 stop is for review, below is not', () => {
    const preset = factsOf(film(2, (s, i) => i === 1 && (s.lighting.preset = 'night')));
    expect(preset.changes.map(brief)).toEqual(['S02<S01 lighting.preset operations->night']);
    expect(preset.changes[0].within).toBe('control-center#1');

    const big = factsOf(film(2, (s, i) => (s.lighting.exposure = i ? 1.5 : 1.0)));
    expect(big.changes.map(brief)).toEqual(['S02<S01 lighting.exposure 1->1.5 review']);
    expect(big.changes[0].note).toMatch(/0\.585 stop/);
    const small = factsOf(film(2, (s, i) => (s.lighting.exposure = i ? 1.2 : 1.0)));
    expect(small.changes.map(brief)).toEqual(['S02<S01 lighting.exposure 1->1.2']);
    expect(Math.log2(1.2)).toBeLessThan(CONTINUITY_LIMITS.exposureStops);
  });

  it('different environment params make two scenes: only the place change is listed between them', () => {
    const f = factsOf(
      film(2, (s, i) => {
        if (i === 1) {
          s.environment.params = { ...s.environment.params, clock: '04:00' };
          s.lighting = { preset: 'night', exposure: 2 };
          researcher(s).holding = 'none';
        }
      }),
    );
    expect(f.scenes.map((s) => s.id)).toEqual(['control-center#1', 'control-center#2']);
    expect(f.sequences).toEqual([]);
    expect(f.changes.map(brief)).toEqual(['S02<S01 place control-center#1->control-center#2']);
  });

  it('a dissolve splits a sequence: equipment across it is not compared, lighting inside the scene still is', () => {
    const f = factsOf(
      film(3, (s, i) => {
        if (i === 1) s.transitionOut = { type: 'dissolve', duration: 0.5 };
        if (i === 2) {
          researcher(s).holding = 'none';
          s.lighting.preset = 'night';
        }
      }),
    );
    expect(f.sequences.map((q) => q.id)).toEqual(['S01-S02']);
    expect(f.changes.map(brief)).toEqual(['S03<S02 lighting.preset operations->night']);
  });

  it('a scene is compared over its own shots, which need not be adjacent', () => {
    const f = factsOf(
      film(3, (s, i) => {
        if (i === 1) {
          s.environment = { template: 'lab-interior', params: {} };
          s.lighting.preset = 'work';
          s.camera.rig = { type: 'static', position: [2.6, 1.5, 4.6], target: [0.8, 1.1, 1.4] };
          researcher(s).at = [1.2, 0, 1.6];
        }
        if (i === 2) s.lighting.preset = 'night';
      }),
    );
    expect(f.changes.map(brief)).toEqual(['S02<S01 place control-center#1->lab-interior#1', 'S03<S02 place lab-interior#1->control-center#1', 'S03<S01 lighting.preset operations->night']);
    expect(f.changes[2].within).toBe('control-center#1');
  });

  it('a track ending at 0 followed by a first key at 1 jumps across the cut (review); a continuous track lists nothing', () => {
    const jump = factsOf(
      film(2, (s, i) => {
        s.tracks = {
          'ctl.screens': i
            ? [[0, 1]]
            : [
                [0, 1],
                [2, 0],
              ],
        };
      }),
    );
    expect(jump.changes.map(brief)).toEqual(['S02<S01 track ctl.screens 0->1 review']);
    expect(jump.changes[0].note).toMatch(/jumps across the cut/);
    // a ramp that ends at the cut and goes on from its value in the next shot: continuous (compared at the cut time, not
    // on the last drawn frame, which is one frame short of it)
    const ramp = factsOf(
      film(2, (s, i) => {
        s.tracks = {
          'ctl.screens': i
            ? [
                [0, 0.5],
                [2, 1],
              ]
            : [
                [0, 0],
                [2, 0.5],
              ],
        };
      }),
    );
    expect(ramp.changes).toEqual([]);
    expect(ramp.shots[0].tracks['ctl.screens']).toEqual({ first: 0, last: 0.5 });
  });

  it('a track on one side of a cut is listed with the other side unknown (the runtime default), not for review', () => {
    const f = factsOf(film(2, (s, i) => i === 0 && (s.tracks = { 'post.shake': [[0, 0.4]] })));
    expect(f.changes.map(brief)).toEqual(['S02<S01 track post.shake 0.4->null']);
    expect(f.changes[0].note).toMatch(/runtime default/);
  });

  it('the camera profile is compared over the whole film, across scenes', () => {
    const f = factsOf(
      film(2, (s, i) => {
        if (i === 1) s.environment.params = { ...s.environment.params, clock: '04:00' };
        if (i === 1) s.look = { preset: 'low-key-mystery@1.1.0' };
      }),
    );
    expect(f.changes.map(brief)).toEqual(['S02<S01 place control-center#1->control-center#2', 'S02<S01 camera.profile documentary-s35@1.0.0->cinema-ff-prime@1.0.0']);
  });

  it('the facts do not depend on the quality or the Cycles switch, are frozen, and refuse the plan of another spec', () => {
    const raw = read(FILM);
    expect(JSON.stringify(factsOf(raw, 'final'))).toBe(JSON.stringify(factsOf(raw, 'draft')));
    // the CLI plans with Cycles off; a run plans with its own switch (a testbed whose shots ask for Cycles included)
    for (const file of [FILM, 'testbeds/testbed-hybrid-control/project.json', 'testbeds/testbed-generated-body/project.json'])
      expect(JSON.stringify(factsOf(read(file), 'preview', true))).toBe(JSON.stringify(factsOf(read(file))));
    expect(Object.isFrozen(factsOf(raw).changes)).toBe(true);
    const other = specOf(film(2));
    expect(() => continuityFacts(specOf(raw), productionPlan(other, { quality: 'draft', cyclesEnabled: false }))).toThrow(/production plan is of/);
  });

  it('every change kind has a scope, and the counts are by kind in CHANGE_KINDS order', () => {
    for (const k of CHANGE_KINDS) expect(['production', 'scene', 'sequence']).toContain(CHANGE_SCOPE[k]);
    const f = factsOf(read('projects/archive-001-the-last-signal/project.json'));
    expect(Object.keys(f.counts.byKind)).toEqual(CHANGE_KINDS.filter((k) => f.counts.byKind[k]));
  });
});

describe('continuity facts: the order does not follow the machine locale', () => {
  it('two changes of one kind in one shot are ordered by code unit, as under a locale that sorts "y" before "j"', () => {
    // Lithuanian collation puts "y" between "i" and "j": the order of the facts (and the bytes of continuity.json)
    // must not depend on where the command runs
    const script = `
      import fs from 'node:fs';
      const { parseProductionSpec } = await import(${JSON.stringify(path.join(REPO, 'src/core/schema.ts'))});
      const { productionPlan } = await import(${JSON.stringify(path.join(REPO, 'src/pipeline/production-plan.ts'))});
      const { continuityFacts } = await import(${JSON.stringify(path.join(REPO, 'src/pipeline/continuity.ts'))});
      const raw = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
      const spec = parseProductionSpec(raw);
      const f = continuityFacts(spec, productionPlan(spec, { quality: 'draft', cyclesEnabled: false }));
      console.log(JSON.stringify({ locale: ['j', 'y'].sort((a, b) => a.localeCompare(b)), controls: f.changes.map((c) => c.control) }));
    `;
    const raw = film(2, (s, i) => {
      s.tracks = { 'ctl.yaw': [[0, i]], 'ctl.jog': [[0, i]] };
    });
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'fae-continuity-locale-'));
    try {
      const file = path.join(dir, 'project.json');
      fs.writeFileSync(file, JSON.stringify(raw));
      const r = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, file], {
        encoding: 'utf8',
        cwd: REPO,
        env: { ...process.env, LC_ALL: 'lt_LT.UTF-8', LANG: 'lt_LT.UTF-8' },
      });
      expect(r.status, r.stderr).toBe(0);
      const out = JSON.parse(r.stdout.trim().split('\n').pop()!) as { locale: string[]; controls: string[] };
      expect(out.controls).toEqual(['ctl.jog', 'ctl.yaw']);
      // in-process (whatever this machine's locale) the same order
      expect(factsOf(raw).changes.map((c) => c.control)).toEqual(['ctl.jog', 'ctl.yaw']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('continuity facts: the designed facts of testbed-production-film', () => {
  const f = factsOf(read(FILM));

  it('two scenes, one sequence S01–S04 (the dissolve S04→S05 and the change of place end it)', () => {
    expect(f.scenes).toEqual([
      { id: 'control-center#1', shots: ['S01', 'S02', 'S03', 'S04'] },
      { id: 'lab-interior#1', shots: ['S05'] },
    ]);
    expect(f.sequences).toEqual([{ id: 'S01-S04', scene: 'control-center#1', shots: ['S01', 'S02', 'S03', 'S04'] }]);
    expect(f.identities).toEqual({ operator: [identityHash(characters['operator-ops11'])], researcher: [identityHash(characters['researcher-hb04'])] });
  });

  it('the lighting change S02→S03, the grip change S03→S04 and the place change S04→S05 are listed, with both values', () => {
    const find = (kind: string, shot: string) => f.changes.find((c) => c.kind === kind && c.shot === shot);
    expect(find('lighting.rig', 'S03')).toMatchObject({ previousShot: 'S02', from: 'laboratory@1.0.0', to: 'low-key@1.0.0', within: 'control-center#1', review: false });
    expect(find('cast.grip', 'S04')).toMatchObject({ previousShot: 'S03', cast: 'researcher', from: 'carry', to: 'read', within: 'S01-S04', review: false });
    expect(find('place', 'S05')).toMatchObject({ previousShot: 'S04', from: 'control-center#1', to: 'lab-interior#1', within: null });
  });

  it('pins the whole list: the looks change on both cuts S02→S03 and S03→S04 (the lighting preset never does), nothing for review', () => {
    // X11's review note: the film's looks also change S03→S04 (low-key-mystery → cold-scifi), so its light rig does too
    expect(f.changes.map(brief)).toEqual([
      'S03<S02 camera.profile documentary-s35@1.0.0->cinema-ff-prime@1.0.0',
      'S03<S02 lighting.rig laboratory@1.0.0->low-key@1.0.0',
      'S03<S02 look.preset lab-clean@1.1.0->low-key-mystery@1.1.0',
      'S03<S02 look.atmosphere lab-haze@1.0.0->volumetric-shafts@1.0.0',
      'S03<S02 look.grade cinematic-neutral@1.1.0->teal-amber@1.1.0',
      'S04<S03 lighting.rig low-key@1.0.0->cold-scifi@1.0.0',
      'S04<S03 look.preset low-key-mystery@1.1.0->cold-scifi@1.1.0',
      'S04<S03 look.atmosphere volumetric-shafts@1.0.0->lab-haze@1.0.0',
      'S04<S03 look.grade teal-amber@1.1.0->cold-scifi@1.1.0',
      'S04<S03 cast.grip researcher carry->read',
      'S04<S03 cast.expression researcher neutral->focus',
      'S05<S04 place control-center#1->lab-interior#1',
    ]);
    expect(f.shots.map((s) => s.lighting.preset)).toEqual(['operations', 'operations', 'operations', 'operations', 'work']);
    expect(continuityCheck(f).status).toBe('pass');
  });

  it('S01–S03 share their set inputs; S04 lists the researcher first, so its look aims its light targets at her: other set inputs; S05 has its own', () => {
    // measured in the runtime (draft, one seed for all): S03 built with S02's seed exports S02's set (the look's rig
    // changes from laboratory to low-key, both aim two spots 1.35 m above the operator); S04 built with S03's seed and
    // look still differs, and with S03's cast order (the operator first) it exports S03's set
    expect(new Set(f.shots.slice(0, 3).map((s) => s.setInputs)).size).toBe(1);
    expect(f.shots[3].setInputs).not.toBe(f.shots[2].setInputs);
    expect(f.shots[4].setInputs).not.toBe(f.shots[0].setInputs);
    const reordered = factsOf(
      (() => {
        const raw = read(FILM);
        raw.shots[3].characters.reverse();
        return raw;
      })(),
    );
    expect(reordered.shots[3].setInputs).toBe(f.shots[2].setInputs);
  });

  it("the look's light targets are set inputs: the number of aimed lights and their subject change them, a rig without aimed lights does not", () => {
    const base = factsOf(film(1)).shots[0].setInputs;
    const withRig = (rig: string, edit: (s: Raw) => void = () => undefined) =>
      factsOf(
        film(1, (s) => {
          s.look = { ...s.look, lighting: rig };
          edit(s);
        }),
      ).shots[0].setInputs;
    // lab-clean's rig is laboratory (two spots); low-key aims two spots too, high-contrast one
    expect(withRig('low-key@1.0.0')).toBe(base);
    expect(withRig('high-contrast@1.0.0')).not.toBe(base);
    // the first-listed cast member is the rig's subject: moving her moves the targets
    expect(withRig('laboratory@1.0.0', (s) => (researcher(s).at = [researcher(s).at[0] + 1, 0, researcher(s).at[2]]))).not.toBe(base);
    // a rig with no spot or directional light adds no target: moving her changes nothing of the set
    const practicals = withRig('practicals@1.0.0');
    expect(withRig('practicals@1.0.0', (s) => (researcher(s).at = [researcher(s).at[0] + 1, 0, researcher(s).at[2]]))).toBe(practicals);
    // a look that names its subject: the cast's place is not used
    const named = withRig('laboratory@1.0.0', (s) => (s.look.subject = [0, 0, 1.9]));
    expect(withRig('laboratory@1.0.0', (s) => ((s.look.subject = [0, 0, 1.9]), (researcher(s).at = [researcher(s).at[0] + 1, 0, researcher(s).at[2]])))).toBe(named);
  });

  // regression: such a cut had equal set inputs and two sets, so the invariant failed a film with nothing wrong in it
  it('what the cast changes in the set is a set input: a stool that someone stands in, and the entrance that someone comes through', () => {
    const second = (edit: (operator: Raw) => void) => {
      const f = factsOf(
        film(2, (s, i) => {
          s.look = { ...s.look, lighting: 'laboratory@1.0.0', subject: [0, 0, 1.9] }; // the lights aim at one point in both shots
          if (!i) return;
          const operator = { ...structuredClone(read(FILM).shots[0].characters.find((c: Raw) => c.cast === 'operator')), actions: [] };
          edit(operator);
          s.characters.push(operator);
        }),
      );
      return f.shots[0].setInputs === f.shots[1].setInputs ? 'equal' : 'other';
    };
    expect(second((o) => (o.at = [2, 0, -2.5]))).toBe('equal'); // one more person in the free floor changes nothing of the set
    expect(second((o) => (o.at = [0.8, 0, -4.15]))).toBe('other'); // the stool of a desk is there: it gives way
    expect(second((o) => Object.assign(o, { at: [0.8, 0, -4.15], actions: [{ clip: 'sit', start: 0, target: [0.8, 0.65, -4.15] }] }))).toBe('equal'); // and stays for who sits on it
    expect(second((o) => (o.at = [2, 0.7, 5.5]))).toBe('other'); // in the door
    expect(second((o) => Object.assign(o, { at: [2, 0.7, 8], actions: [{ clip: 'walk', start: 0, path: [[2, 0.7, 3.4]] }] }))).toBe('other');
  });

  it('a subject named by a part of a cast member other than the feet follows the pose: turning her changes the set inputs, unless the part is the feet', () => {
    const at = (subject: string, rotationY?: number) =>
      factsOf(
        film(1, (s) => {
          s.look = { ...s.look, lighting: 'laboratory@1.0.0', subject };
          if (rotationY !== undefined) researcher(s).rotationY = rotationY;
        }),
      ).shots[0].setInputs;
    // the chest (`@researcher`) and the head move when she turns on the spot; the root (`.feet`) does not
    expect(at('@researcher', 0.4)).not.toBe(at('@researcher'));
    expect(at('@researcher.head', 0.4)).not.toBe(at('@researcher.head'));
    expect(at('@researcher.feet', 0.4)).toBe(at('@researcher.feet'));
  });
});

describe('continuity: ARCHIVE 001–003 from their spec files (read only)', () => {
  // A later edit of a film changes these numbers on purpose: re-pin them with the change, after looking at the list.
  const PINNED: Record<string, { changes: number; review: number; byKind: Record<string, number> }> = {
    'archive-001-the-last-signal': { changes: 46, review: 9, byKind: { place: 2, 'lighting.preset': 3, 'lighting.exposure': 8, 'cast.holding': 4, track: 29 } },
    'archive-002-the-unsent-reply': { changes: 27, review: 5, byKind: { place: 4, 'lighting.preset': 3, 'lighting.exposure': 4, 'lighting.intent': 2, 'cast.expression': 1, track: 13 } },
    'archive-003-the-third-signature': { changes: 36, review: 10, byKind: { place: 2, 'lighting.preset': 3, 'lighting.exposure': 5, 'cast.holding': 3, 'cast.expression': 3, track: 20 } },
  };

  for (const id of ARCHIVES)
    it(`${id}: no invariant violated, the check passes, and the count of changes is pinned`, () => {
      const f = factsOf(read(`projects/${id}/project.json`));
      for (const hashes of Object.values(f.identities)) expect(hashes).toHaveLength(1);
      const check = continuityCheck(f);
      expect(check.status).toBe('pass');
      expect((check.data as { violations: unknown[] }).violations).toEqual([]);
      expect(f.counts).toEqual(PINNED[id]);
    });
});

/** Records for the facts' shots: every cast member with the library identity, no set, no pose (then overridden). */
function records(f: ContinuityFacts, edit: (r: ResolvedShotRecord) => void = () => undefined): ResolvedShotRecord[] {
  return f.shots.map((s) => {
    const r: ResolvedShotRecord = { shot: s.shot, backend: 'threejs', identities: Object.fromEntries(s.cast.map((c) => [c.cast, c.identity])) };
    edit(r);
    return r;
  });
}
const pose = (x: number, z: number, headingDeg: number) => ({ position: [x, 0, z] as [number, number, number], heading: (headingDeg * Math.PI) / 180 });

describe('resolved continuity: invariants and the state across cuts', () => {
  const f = factsOf(read(FILM));

  it('one identity per cast member over the run passes; two hashes for one cast member fail, naming the shots and both hashes', () => {
    const ok = resolvedContinuity(f, records(f));
    expect(ok.invariants.find((i) => i.id === 'identity')).toMatchObject({ tested: 9, untested: [], violations: [] });
    expect(continuityCheck(f, ok).status).toBe('pass');

    const bad = resolvedContinuity(
      f,
      records(f, (r) => {
        if (r.shot === 'S03') r.identities.researcher = 'ffffffffffffffff';
      }),
    );
    const [v] = bad.invariants.find((i) => i.id === 'identity')!.violations;
    expect(v).toEqual({ invariant: 'identity', shot: 'S03', firstShot: 'S01', cast: 'researcher', hashes: [identityHash(characters['researcher-hb04']), 'ffffffffffffffff'] });
    const check = continuityCheck(f, bad);
    expect(check.status).toBe('fail');
    expect(check.detail).toContain('researcher is ffffffffffffffff in S03');
    expect(check.detail).toContain(`but ${identityHash(characters['researcher-hb04'])} in S01`);
  });

  it('a Cycles shot built from an older library definition fails the identity invariant against the Three.js shots (run records)', () => {
    const spec = specOf(read(FILM));
    const stale = { ...characters['researcher-hb04'], height: characters['researcher-hb04'].height + 0.01 };
    const shots = {
      S01: { backend: 'threejs' as const },
      S02: { backend: 'cycles' as const, cycles: { identities: { researcher: identityHash(stale), operator: identityHash(characters['operator-ops11']) }, warnings: [] } },
    };
    const recs = runRecords(spec, shots);
    expect(recs.map((r) => [r.shot, r.backend])).toEqual([
      ['S01', 'threejs'],
      ['S02', 'cycles'],
    ]);
    expect(recs[0].identities).toEqual(drawnIdentities(spec, spec.shots[0]));
    const check = continuityCheck(f, resolvedContinuity(f, recs));
    expect(check.status).toBe('fail');
    expect(check.detail).toBe(`identity: researcher is ${identityHash(stale)} in S02 but ${identityHash(characters['researcher-hb04'])} in S01`);
  });

  it('a generated body drawn by Cycles and by Three.js from the shared identity model is one identity; drawn procedurally by Three.js it is another', () => {
    // testbed-generated-body's operator has a generated body; S04 is S02 again, drawn by Three.js
    const raw = read('testbeds/testbed-generated-body/project.json');
    const s04 = structuredClone(raw.shots.find((s: Raw) => s.id === 'S02'));
    s04.id = 'S04';
    delete s04.render;
    raw.shots.push(s04);
    const spec = specOf(raw);
    const gf = factsOf(raw);
    const built = identityHash(castCharacter(spec, 'operator')!);
    expect(built).not.toBe(identityHash(characters[spec.cast.find((m) => m.id === 'operator')!.character]));
    const shots = { S02: { backend: 'cycles' as const, cycles: { identities: { operator: built }, warnings: [] } }, S04: { backend: 'threejs' as const } };
    // the render stage passes the shared models (cast → identity asset) when FAE_CINEMATIC_IDENTITIES is on
    const shared = runRecords(spec, shots, { operator: 'operator-asset' });
    expect(shared.find((r) => r.shot === 'S04')!.identities).toEqual({ operator: built });
    expect(continuityCheck(gf, resolvedContinuity(gf, shared)).status).toBe('pass');
    // without them Three.js draws the library body procedurally: two bodies on screen, a loud failure
    const procedural = continuityCheck(gf, resolvedContinuity(gf, runRecords(spec, shots)));
    expect(procedural.status).toBe('fail');
    expect(procedural.detail).toContain(`operator is ${identityHash(characters[spec.cast.find((m) => m.id === 'operator')!.character])} in S04 but ${built} in S02`);
  });

  it('environment: a set exported twice from two loads of one shot must be one set; a scene without such a pair is named', () => {
    const A = 'a'.repeat(64);
    const B = 'b'.repeat(64);
    const bad = resolvedContinuity(
      f,
      records(f, (r) => {
        if (r.shot === 'S01') Object.assign(r, { setSha256: A, setSha256Repeat: B });
      }),
    );
    const env = bad.invariants.find((i) => i.id === 'environment')!;
    expect(env.tested).toBe(1);
    expect(env.untested).toEqual(['lab-interior#1: no set exported twice']);
    expect(env.violations).toEqual([{ invariant: 'environment', shot: 'S01', firstShot: 'S01', scene: 'control-center#1', hashes: [A, B] }]);
    const check = continuityCheck(f, bad);
    expect(check.status).toBe('fail');
    expect(check.detail).toBe(`environment: S01 (scene control-center#1) exports set ${A}, then ${B} when loaded again with the same inputs and seed`);

    // S02 gives the runtime S01's set inputs and shows another set (S04 has other inputs: that is a change, below)
    const redrawn = resolvedContinuity(
      f,
      records(f, (r) => r.shot !== 'S05' && (r.setSha256 = r.shot === 'S01' ? A : B)),
    );
    expect(redrawn.invariants.find((i) => i.id === 'environment')!.violations).toEqual([{ invariant: 'environment', shot: 'S02', firstShot: 'S01', scene: 'control-center#1', hashes: [A, B] }]);
    expect(continuityCheck(f, redrawn).detail).toBe(`environment: S02 (scene control-center#1) exports set ${B}, but S01 exports ${A} from the same set inputs`);

    // one scene loaded twice, the other never: the text names both ways to compare, and what was not compared
    const once = resolvedContinuity(
      f,
      records(f, (r) => {
        if (r.shot === 'S01') Object.assign(r, { setSha256: A, setSha256Repeat: A });
      }),
    );
    expect(continuityCheck(f, once).detail).toContain(
      'environment: 1 set(s) equal to one of the same inputs (the shot loaded again, or the shot before it in the scene); 1 scene(s) with no set exported twice',
    );

    const ok = resolvedContinuity(
      f,
      records(f, (r) => {
        if (r.shot === 'S01' || r.shot === 'S05') Object.assign(r, { setSha256: A, setSha256Repeat: A });
      }),
    );
    expect(ok.invariants.find((i) => i.id === 'environment')).toEqual({ id: 'environment', tested: 2, untested: [], violations: [] });
    expect(continuityCheck(f, ok).status).toBe('pass');
  });

  it('sets: consecutive shots of one scene are listed with both set hashes and seeds; a difference with other set inputs is for review, never a failure', () => {
    // as the runtime builds them: one seed and one set for S01 to S03, another set for S04 (CONTINUITY.md)
    const res = resolvedContinuity(
      f,
      records(f, (r) => {
        Object.assign(r, { seed: 908001, setSha256: (r.shot < 'S04' ? '1' : '4').repeat(64) });
      }),
    );
    expect(res.sets.map((s) => `${s.previousShot}→${s.shot} ${s.scene} ${s.from.seed}→${s.to.seed} ${s.sameSetInputs} ${s.review}`)).toEqual([
      'S01→S02 control-center#1 908001→908001 true false',
      'S02→S03 control-center#1 908001→908001 true false',
      // S04 lists the researcher first: the look's light targets move with her (other set inputs)
      'S03→S04 control-center#1 908001→908001 false true',
    ]);
    expect(res.sets[2].from.set).toBe('1'.repeat(64));
    expect(res.sets[2].to.set).toBe('4'.repeat(64));
    expect(res.unmeasuredSets).toEqual([]);
    const check = continuityCheck(f, res);
    expect(check.status).toBe('pass');
    expect(check.detail).toContain('sets: 3 pair(s) of shots of one scene compared, 1 differ, 0 not compared');
    expect(check.data).toMatchObject({ sets: { compared: 3, differ: 1, unmeasured: 0 } });

    // equal hashes are listed too, not for review; a pair without both hashes is named
    const same = resolvedContinuity(
      f,
      records(f, (r) => r.shot !== 'S03' && (r.setSha256 = 'a'.repeat(64))),
    );
    expect(same.sets.map((s) => `${s.previousShot}→${s.shot} ${s.from.seed} ${s.review}`)).toEqual(['S01→S02 null false']);
    expect(same.unmeasuredSets).toEqual(['S02→S03', 'S03→S04']);
  });

  it('measures each cast member across each cut of the sequence, in metres and degrees; beyond the limits it is for review', () => {
    const at: Record<string, { first: ReturnType<typeof pose>; last: ReturnType<typeof pose> }> = {};
    const res = resolvedContinuity(
      f,
      records(f, (r) => {
        const i = Number(r.shot.slice(1));
        r.poses = Object.fromEntries(
          Object.keys(r.identities).map((c) => {
            // the researcher ends S02 at x = 1.70 and starts S03 1 m further; everything else carries over exactly
            const shift = c === 'researcher' && i === 3 ? 1 : 0;
            at[c] = { first: pose(1.7 + shift, -4.05, -103.24), last: pose(1.7 + shift, -4.05, -103.24) };
            return [c, at[c]];
          }),
        );
      }),
    );
    expect(res.state.map((s) => `${s.previousShot}→${s.shot} ${s.cast} ${s.distanceM} ${s.headingDeg} ${s.review}`)).toEqual([
      'S01→S02 operator 0 0 false',
      'S01→S02 researcher 0 0 false',
      'S02→S03 operator 0 0 false',
      'S02→S03 researcher 1 0 true',
      'S03→S04 operator 0 0 false',
      'S03→S04 researcher 1 0 true',
    ]);
    expect(res.unmeasured).toEqual([]);
    // the cast member list order is the first shot's; the S04 operator is offscreen but still measured
    const check = continuityCheck(f, res);
    expect(check.status).toBe('pass');
    expect(check.detail).toContain('state: 6 cut(s) measured, 2 for review, 0 not measured');
  });

  it('a heading difference is the smallest angle (179° and −179° are 2° apart), and a cut without poses is named', () => {
    expect(headingDifferenceDeg(Math.PI * (179 / 180), -Math.PI * (179 / 180))).toBeCloseTo(2, 9);
    expect(headingDifferenceDeg(0, Math.PI * 4 + 0.1)).toBeCloseTo((0.1 * 180) / Math.PI, 9);
    const res = resolvedContinuity(f, records(f));
    expect(res.state).toEqual([]);
    expect(res.unmeasured).toEqual(['S01→S02 operator', 'S01→S02 researcher', 'S02→S03 operator', 'S02→S03 researcher', 'S03→S04 operator', 'S03→S04 researcher']);
  });

  it('a pose that is not finite is named as not measured, never counted as a measured cut that is not for review', () => {
    // a NaN or missing coordinate measured NaN m, which no limit catches: the cut read as measured and fine
    const nan = (shot: string, cast: string, p: ReturnType<typeof pose>) => (r: ResolvedShotRecord) => {
      if (r.shot === shot) r.poses = { ...r.poses, [cast]: { first: p, last: p } };
    };
    const res = resolvedContinuity(
      f,
      records(f, (r) => {
        r.poses = Object.fromEntries(Object.keys(r.identities).map((c) => [c, { first: pose(0, 0, 0), last: pose(0, 0, 0) }]));
        nan('S03', 'researcher', { position: [Number.NaN, 0, 0], heading: 0 })(r);
        nan('S04', 'operator', { position: [0, 0, 0], heading: Number.POSITIVE_INFINITY })(r);
        nan('S02', 'operator', { position: [0, 0] as unknown as [number, number, number], heading: 0 })(r);
      }),
    );
    expect(res.state.map((s) => `${s.previousShot}→${s.shot} ${s.cast} ${s.distanceM} ${s.headingDeg}`)).toEqual(['S01→S02 researcher 0 0']);
    expect(res.unmeasured).toEqual([
      'S01→S02 operator: a pose that is not finite',
      'S02→S03 operator: a pose that is not finite',
      'S02→S03 researcher: a pose that is not finite',
      'S03→S04 operator: a pose that is not finite',
      'S03→S04 researcher: a pose that is not finite',
    ]);
    expect(continuityCheck(f, res).detail).toContain('state: 1 cut(s) measured, 0 for review, 5 not measured');
  });

  it('refuses a record of an unknown shot and two records of one shot', () => {
    expect(() => resolvedContinuity(f, [{ shot: 'S99', backend: 'threejs', identities: {} }])).toThrow(/S99/);
    const r: ResolvedShotRecord = { shot: 'S01', backend: 'threejs', identities: {} };
    expect(() => resolvedContinuity(f, [r, r])).toThrow(/two records of shot S01/);
  });

  it('names what the records do not hold instead of passing it', () => {
    const res = resolvedContinuity(f, [{ shot: 'S01', backend: 'threejs', identities: { researcher: f.identities.researcher[0] } }]);
    expect(res.invariants.find((i) => i.id === 'identity')!.untested).toEqual([
      'S01 operator: no identity in the record',
      'S02 operator: no record',
      'S02 researcher: no record',
      'S03 operator: no record',
      'S03 researcher: no record',
      'S04 researcher: no record',
      'S04 operator: no record',
      'S05 researcher: no record',
    ]);
  });
});

describe('the continuity check never warns', () => {
  it('returns pass or fail only, over every spec of the repository and every synthetic case above', () => {
    const statuses = new Set<string>();
    const specs = ['projects', 'testbeds'].flatMap((tree) =>
      fs
        .readdirSync(path.join(REPO, tree), { withFileTypes: true })
        .filter((d) => d.isDirectory() && fs.existsSync(path.join(REPO, tree, d.name, 'project.json')))
        .map((d) => `${tree}/${d.name}/project.json`),
    );
    for (const file of specs) {
      const f = factsOf(read(file));
      statuses.add(continuityCheck(f).status);
      statuses.add(continuityCheck(f, resolvedContinuity(f, records(f))).status);
      statuses.add(
        continuityCheck(
          f,
          resolvedContinuity(
            f,
            records(f, (r) => {
              for (const c of Object.keys(r.identities)) r.identities[c] = r.shot;
            }),
          ),
        ).status,
      );
    }
    expect([...statuses].sort()).toEqual(['fail', 'pass']);
  });
});

describe('resolveShots with an injected session (no Chromium)', () => {
  it('records identities, seeds, poses on the first and last editorial frames, camera continuity, the sets of a scene and one repeated set per scene', async () => {
    const spec = specOf(read(FILM));
    const f = factsOf(read(FILM));
    const calls: string[] = [];
    let loaded = '';
    const session: ContinuitySession = {
      load: async (p) => {
        loaded = p.shot.id;
        calls.push(`load ${loaded}`);
      },
      sample: async (frame) => ({ camera: { position: [frame * 0.001, 1.5, 3], quaternion: [0, 0, 0, 1], fovDeg: 40 } }),
      feet: async (frames) => {
        calls.push(`feet ${loaded} ${frames.join(',')}`);
        const shot = spec.shots.find((s) => s.id === loaded)!;
        return Object.fromEntries(shot.characters.map((c) => [c.cast, frames.map((frame) => ({ frame, root: [frame, 0, 0] as [number, number, number], heading: 0 }))]));
      },
      exportSet: async () => {
        calls.push(`set ${loaded}`);
        // a minimal GLB: header and a JSON chunk naming the shot's scene only
        const json = Buffer.from(JSON.stringify({ asset: { version: '2.0' } }).padEnd(24, ' '));
        const glb = Buffer.alloc(12 + 8 + json.length);
        glb.writeUInt32LE(0x46546c67, 0);
        glb.writeUInt32LE(2, 4);
        glb.writeUInt32LE(glb.length, 8);
        glb.writeUInt32LE(json.length, 12);
        glb.writeUInt32LE(0x4e4f534a, 16);
        json.copy(glb, 20);
        return { glb };
      },
    };
    const res = await resolveShots(session, spec, f);
    // the set is exported for S01–S04 (a scene of four shots), not for S05 (alone in its scene); then S01 is loaded
    // again after the other shots and its set exported a second time (the environment invariant)
    expect(calls.filter((c) => c.startsWith('set') || c.startsWith('load'))).toEqual([
      'load S01',
      'set S01',
      'load S02',
      'set S02',
      'load S03',
      'set S03',
      'load S04',
      'set S04',
      'load S05',
      'load S01',
      'set S01',
    ]);
    expect(calls.filter((c) => c.startsWith('feet'))).toEqual(f.shots.map((s) => `feet ${s.shot} 0,${s.frames - 1}`));
    // the seed of the set: that of the first shot of the scene (S01 to S04, S05)
    expect(res.map((r) => r.record.seed)).toEqual([1, 1, 1, 1, 5].map((n) => spec.seed * 1000 + n));
    expect(res.map((r) => Boolean(r.record.setSha256Repeat))).toEqual([true, false, false, false, false]);
    expect(res.map((r) => r.record.shot)).toEqual(['S01', 'S02', 'S03', 'S04', 'S05']);
    expect(res[0].record.identities).toEqual(drawnIdentities(spec, spec.shots[0]));
    expect(res[1].record.poses!.researcher).toEqual({ first: { position: [0, 0, 0], heading: 0 }, last: { position: [f.shots[1].frames - 1, 0, 0], heading: 0 } });
    expect(res.every((r) => r.camera && r.camera.findings.length === 0)).toBe(true);
    expect(res[3].camera!.frames).toBe(f.shots[3].renderFrames);
    const resolved = resolvedContinuity(
      f,
      res.map((r) => r.record),
    );
    expect(resolved.invariants.find((i) => i.id === 'environment')).toEqual({ id: 'environment', tested: 3, untested: ['lab-interior#1: no set exported twice'], violations: [] });
    expect(resolved.sets.map((s) => s.review)).toEqual([false, false, false]);
    // `all` exports every set and repeats the first shot of each scene; `none` exports nothing
    calls.length = 0;
    const all = await resolveShots(session, spec, f, { sets: 'all', camera: false });
    expect(calls.filter((c) => c.startsWith('set'))).toEqual(['set S01', 'set S02', 'set S03', 'set S04', 'set S05', 'set S01', 'set S05']);
    expect(all.every((r) => r.camera === undefined)).toBe(true);
    calls.length = 0;
    await resolveShots(session, spec, f, { sets: 'none', camera: false });
    expect(calls.filter((c) => c.startsWith('set'))).toEqual([]);
    await expect(resolveShots(session, spec, f, { shots: ['S09'] })).rejects.toThrow(/no shot "S09"/);
  });

  it('a session of the test’s own, closed when vitest aborts the test (its timeout), stops the resolveShots that vitest lets run on (tests/runtime-test-session.ts)', async () => {
    const spec = specOf(read(FILM));
    const f = factsOf(read(FILM));
    const log: string[] = [];
    // like RuntimeSession: every call is asynchronous, and refused once the browser is closed
    const fake = (name: string) => {
      let closed = false;
      let closes = 0;
      const call = async <T>(what: string, value: T): Promise<T> => {
        await new Promise((r) => setImmediate(r));
        log.push(`${name} ${what}${closed ? ' refused' : ''}`);
        if (closed) throw new Error('Target page, context or browser has been closed');
        return value;
      };
      return {
        closes: () => closes,
        close: async () => {
          closes++;
          if (!closed) log.push(`${name} closed`);
          closed = true;
        },
        load: (p: { shot: { id: string } }) => call(`load ${p.shot.id}`, undefined),
        sample: () => call('sample', { camera: { position: [0, 1.5, 3] as [number, number, number], quaternion: [0, 0, 0, 1] as [number, number, number, number], fovDeg: 40 } }),
        feet: (frames: number[]) => call(`feet ${frames.join(',')}`, {}),
        exportSet: () => call('exportSet', { glb: Buffer.alloc(0) }),
      } satisfies ContinuitySession & { close(): Promise<void>; closes(): number };
    };
    const timeout = () => new Error('Test timed out in 300000ms.');
    const opts = (abort: AbortController) => ({ sets: 'none' as const, camera: false, onShot: (shot: string) => void (shot === 'S01' && abort.abort(timeout())) });
    const loads = () => log.filter((l) => / load /.test(l));

    // the failure on CI: one session for every test, and nothing listens to the signal, so after the abort the shots go
    // on loading into the page the next test reads
    const shared = fake('shared');
    const a = new AbortController();
    expect((await resolveShots(shared, spec, f, opts(a))).map((r) => r.record.shot)).toEqual(['S01', 'S02', 'S03', 'S04', 'S05']);
    expect(a.signal.aborted).toBe(true);
    expect(loads()).toEqual(['shared load S01', 'shared load S02', 'shared load S03', 'shared load S04', 'shared load S05']);

    // the session of its own is closed at the abort: the next runtime call is refused and nothing more runs on it
    log.length = 0;
    const own = fake('own');
    const b = new AbortController();
    await expect(
      withOwnSession(
        b.signal,
        async () => own,
        (s) => resolveShots(s, spec, f, opts(b)),
      ),
    ).rejects.toThrow(/has been closed/);
    expect(log.slice(log.indexOf('own closed'))).toEqual(['own closed', 'own load S02 refused']);
    expect(loads()).toEqual(['own load S01', 'own load S02 refused']);

    // aborted while the browser opened: the test's work never starts, and the session is closed
    log.length = 0;
    const late = fake('late');
    const c = new AbortController();
    c.abort(timeout());
    let started = false;
    await expect(
      withOwnSession(
        c.signal,
        async () => late,
        async () => (started = true),
      ),
    ).rejects.toThrow(/timed out/);
    expect([started, late.closes(), log]).toEqual([false, 1, ['late closed']]);

    // a test that ends in time closes its session once; an abort after it touches nothing
    log.length = 0;
    const done = fake('done');
    const d = new AbortController();
    expect(
      (
        await withOwnSession(
          d.signal,
          async () => done,
          (s) => resolveShots(s, spec, f, { shots: ['S02'], sets: 'none', camera: false }),
        )
      ).map((r) => r.record.shot),
    ).toEqual(['S02']);
    d.abort(timeout());
    expect([done.closes(), log.at(-1)]).toEqual([1, 'done closed']);
  });
});

describe('the continuity CLI without --resolve (reads the spec, writes nothing)', () => {
  const cli = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', path.join(REPO, 'src/cli/continuity.ts'), ...args], { encoding: 'utf8', cwd: REPO });

  it('prints the changes and the check of a film, and --json prints the facts', () => {
    const r = cli('testbed-production-film');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('S04 ← S03  cast.grip researcher: carry → read  [S01-S04]');
    expect(r.stdout).toMatch(/check continuity: PASS — 12 change\(s\) listed/);
    const j = cli('testbed-production-film', '--json');
    expect(j.status, j.stderr).toBe(0);
    expect(JSON.parse(j.stdout)).toEqual(JSON.parse(JSON.stringify(factsOf(read(FILM)))));
  });

  it('exits 1 with the reason for an unknown project or option', () => {
    const r = cli('no-such-project');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/Project "no-such-project" not found/);
    const o = cli('testbed-production-film', '--resolv');
    expect(o.status).toBe(1);
    expect(o.stderr).toMatch(/^usage:/);
  });
});
