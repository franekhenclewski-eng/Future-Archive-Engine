import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STRUCTURES, ROLE_BEAT } from '../src/engines/story/structures.js';
import { STAGES, WORLDS, pickWorld } from '../src/engines/story/worlds.js';
import { composeFilm, speakable, fillTemplate } from '../src/engines/story/composer.js';
import { critiqueSpec } from '../src/engines/story/critique.js';
import { generateStory } from '../src/engines/story/engine.js';
import { isLocalUrl, localModel, refineNarration } from '../src/engines/story/llm.js';
import { validateSpec } from '../src/engines/story/validate.js';
import { environments } from '../src/engines/render/library/catalog.js';
import { buildTimeline } from '../src/core/timeline.js';

const BEATS = ['hook', 'setup', 'development', 'escalation', 'climax', 'resolution'];

describe('narrative structures', () => {
  it('has nine structures whose roles escalate in beat order and end in a resolution', () => {
    expect(Object.keys(STRUCTURES)).toHaveLength(9);
    for (const st of Object.values(STRUCTURES)) {
      const beats = st.slots.map((s) => BEATS.indexOf(ROLE_BEAT[s.role]));
      expect(beats[0], st.id).toBe(0);
      for (let i = 1; i < beats.length; i++) expect(beats[i], `${st.id} slot ${i}`).toBeGreaterThanOrEqual(beats[i - 1]);
      expect(
        st.slots.filter((s) => s.intent === 'climax'),
        st.id,
      ).toHaveLength(1);
      const total = st.slots.reduce((a, s) => a + s.duration, 0);
      expect(total, st.id).toBeGreaterThanOrEqual(34);
      expect(total, st.id).toBeLessThanOrEqual(43);
    }
  });
});

describe('stages', () => {
  it('only address controls, anchors and presets the catalog defines', () => {
    for (const st of Object.values(STAGES)) {
      const env = environments[st.env];
      expect(env, st.env).toBeTruthy();
      expect(env.scope).toBe(st.scope);
      for (const c of Object.values(st.controls)) expect(env.controls[c!], `${st.env}.${c}`).toBeTruthy();
      for (const p of [...Object.values(st.presets), ...Object.values(st.intentPresets ?? {})]) expect(env.lightingPresets[p!], `${st.env} preset ${p}`).toBeTruthy();
      if (typeof st.key.point === 'string') expect(env.anchors[st.key.point], `${st.env} key`).toBeTruthy();
      for (const k of Object.keys(st.climaxTracks ?? {})) expect(env.controls[k.split('.')[1]], k).toBeTruthy();
    }
    for (const w of Object.values(WORLDS)) for (const e of [w.exterior, w.main, w.second].filter(Boolean)) expect(STAGES[e!], `${w.id} → ${e}`).toBeTruthy();
  });
});

describe('composer', () => {
  it('every structure × world composes into a spec with no validation errors', () => {
    let seed = 1;
    for (const st of Object.values(STRUCTURES))
      for (const w of Object.values(WORLDS)) {
        const { spec } = composeFilm({ id: 'c-test', archiveNumber: 5, topic: 'test', structure: st, world: w, seed: seed++ });
        const errors = validateSpec(spec).filter((i) => i.severity === 'error');
        expect(errors, `${st.id} × ${w.id}`).toEqual([]);
        const d = buildTimeline(spec).duration;
        expect(d).toBeGreaterThanOrEqual(30);
        expect(d).toBeLessThanOrEqual(45);
      }
  });

  it('is deterministic and keeps dates consistent between narration, overlays and props', () => {
    const a = composeFilm({ id: 'c', archiveNumber: 2, topic: 't', structure: STRUCTURES['alternate-history'], world: WORLDS['deep-array'], seed: 42 });
    const b = composeFilm({ id: 'c', archiveNumber: 2, topic: 't', structure: STRUCTURES['alternate-history'], world: WORLDS['deep-array'], seed: 42 });
    expect(a.spec).toEqual(b.spec);
    const year = a.vars.year;
    expect(a.spec.setting.era).toContain(year);
    expect(a.spec.shots[0].overlays.find((o) => o.kind === 'timestamp')!.text).toContain(year);
    const note = a.spec.shots.flatMap((s) => s.props).find((p) => p.asset === 'teleprinter-note')!;
    expect(String(note.params.date)).toMatch(new RegExp(`${year}$`));
    const future = a.spec.shots.flatMap((s) => s.narration).find((n) => n.text.includes(a.vars.future));
    expect(future).toBeTruthy();
    expect(Number(a.vars.future)).toBeGreaterThan(Number(year));
  });

  it('never asks for facial expressions on characters whose visor hides the face', () => {
    const { spec } = composeFilm({ id: 'c', archiveNumber: 2, topic: 't', structure: STRUCTURES['experiment-out-of-control'], world: WORLDS.containment, seed: 3 });
    const tech = spec.shots.flatMap((s) => s.characters).filter((c) => c.cast === 'tech');
    expect(tech.length).toBeGreaterThan(0);
    for (const c of tech) expect(c.actions.every((a) => a.expression === undefined)).toBe(true);
  });

  it('speaks years, clock times and small numbers', () => {
    expect(speakable('In 2034, at 02:05, six hours.')).toBe('In twenty thirty-four, at two oh five, six hours.');
    expect(speakable('Test fourteen at 03:00.')).toBe("Test fourteen at three o'clock.");
    expect(fillTemplate('{Team} came to {site}.', { team: 'two operators', site: 'Vesper Deep' })).toBe('Two operators came to Vesper Deep.');
    expect(() => fillTemplate('{nope}', {})).toThrow();
  });
});

describe('story critique', () => {
  const base = () => composeFilm({ id: 'c', archiveNumber: 2, topic: 't', structure: STRUCTURES['unknown-signal'], world: WORLDS['deep-array'], seed: 7 }).spec;

  it('passes a composed film without errors', () => {
    expect(critiqueSpec(base()).issues.filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('flags repeated lines, a revelation before evidence, and narration the picture contradicts', () => {
    const s = base();
    s.shots[3].narration[0].text = s.shots[2].narration[0].text;
    expect(critiqueSpec(s).issues.some((i) => i.severity === 'error' && /repeats/.test(i.message))).toBe(true);

    const r = base();
    r.shots[1].story!.role = 'twist';
    expect(critiqueSpec(r).issues.some((i) => /revelation\/twist comes before/.test(i.message))).toBe(true);

    const e = base();
    const withPeople = e.shots.findIndex((x) => x.characters.length > 0 && x.beat !== 'setup');
    e.shots[withPeople].narration[0].text = 'By then the room was empty.';
    expect(critiqueSpec(e).issues.some((i) => /empty\/gone/.test(i.message))).toBe(true);
  });

  it('flags a flat tension curve and an inert shot', () => {
    const s = base();
    s.shots.forEach((x) => (x.story!.tension = 0.5));
    s.shots[1].camera.rig = { type: 'static', position: [0, 1.6, 4], target: [0, 1.2, 0] };
    s.shots[1].camera.handheld = 0;
    s.shots[1].tracks = {};
    s.shots[1].characters = [];
    const msgs = critiqueSpec(s).issues.map((i) => i.message);
    expect(msgs.some((m) => /does not rise/.test(m) || /not the most tense/.test(m))).toBe(true);
    expect(msgs.some((m) => /visually inert/.test(m))).toBe(true);
  });
});

describe('story engine', () => {
  it('maps topics onto worlds and structures', () => {
    expect(pickWorld('A radio telescope array receives a reply').world.id).toBe('deep-array');
    expect(pickWorld('A deep sea probe brings up a sample').world.id).toBe('offshore');
    const r = generateStory({ id: 'e', topic: 'A radio telescope receives a reply to a message that was never sent', seed: 3 });
    expect(r.chosen.structure.id).toBe('unknown-signal');
    expect(r.candidates).toHaveLength(3);
    expect(r.spec.alternatives).toHaveLength(2);
    expect(validateSpec(r.spec).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('produces different films for different topics (diversity)', () => {
    const topics = [
      'An experiment in a containment lab will not stop',
      'A routine night shift at the grid control centre',
      'Logs describe a future that never happened at a polar station',
      'Everyone on an offshore platform sees a light in the sea',
    ];
    const films = topics.map((t, i) => generateStory({ id: `d${i}`, topic: t, seed: 11 }).spec);
    expect(new Set(films.map((f) => f.structure)).size).toBe(4);
    expect(new Set(films.map((f) => f.world)).size).toBeGreaterThanOrEqual(3);
    expect(new Set(films.map((f) => f.title)).size).toBe(4);
  });

  it('avoids titles already used in the series', () => {
    const a = generateStory({ id: 'e', topic: 'a reply to an unsent message', structure: 'unknown-signal', world: 'deep-array', seed: 1 });
    const b = generateStory({ id: 'e', topic: 'a reply to an unsent message', structure: 'unknown-signal', world: 'deep-array', seed: 1, usedTitles: [a.spec.title] });
    expect(b.spec.title).not.toBe(a.spec.title);
  });
});

describe('local LLM adapter', () => {
  let server: http.Server;
  let url = '';
  let answer = '';
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        if (answer === '__redirect__') {
          res.writeHead(307, { location: 'https://example.com/chat/completions' });
          res.end();
          return;
        }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: answer } }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('refuses hosted endpoints', () => {
    expect(isLocalUrl('http://127.0.0.1:8080/v1')).toBe(true);
    expect(isLocalUrl('https://api.example.com/v1')).toBe(false);
    expect(() => localModel('https://api.example.com/v1')).toThrow(/non-local/);
  });

  it('does not follow redirects from a loopback endpoint', async () => {
    const original = answer;
    answer = '__redirect__';
    try {
      await expect(localModel(url).complete('system', 'user')).rejects.toThrow(/refused redirect|local LLM 307/);
    } finally {
      // restored however the expectation ends, so a failure here does not leave the server redirecting the next test
      answer = original;
    }
  });

  it('gates proposals: new numbers and over-long lines are rejected, a clean rewording is accepted', async () => {
    const spec = composeFilm({ id: 'c', archiveNumber: 2, topic: 't', structure: STRUCTURES['ordinary-disturbing'], world: WORLDS['grid-control'], seed: 9 }).spec;
    const model = localModel(url);
    answer = 'In 1999 something happened.';
    let r = await refineNarration({ ...spec, shots: spec.shots.slice(0, 1).concat(spec.shots.slice(1)) }, model);
    expect(r.proposals[0].accepted).toBe(false);
    expect(r.proposals[0].reason).toMatch(/numbers/);
    answer = 'word '.repeat(30).trim();
    r = await refineNarration(spec, model);
    expect(r.proposals.every((p) => !p.accepted)).toBe(true);
    answer = 'Just another quiet night shift.';
    r = await refineNarration(spec, model);
    expect(r.proposals[0].accepted).toBe(true);
    expect(r.spec.shots[0].narration[0].text).toBe('Just another quiet night shift.');
    // the same answer for later shots would duplicate the accepted line
    expect(r.proposals.slice(1).every((p) => !p.accepted)).toBe(true);
  });
});

describe('operator title', () => {
  it('a fixed title replaces the template title everywhere, without changing anything else', () => {
    const base = { id: 'e', topic: 'a reply to an unsent message', structure: 'unknown-signal', world: 'deep-array', seed: 1 };
    const a = generateStory(base);
    const b = generateStory({ ...base, title: 'The Unsent Reply' });
    expect(b.spec.title).toBe('The Unsent Reply');
    const endCard = b.spec.shots.at(-1)!.overlays.find((o) => o.kind === 'end-card')!;
    expect(endCard.text).toContain('THE UNSENT REPLY');
    expect(b.spec.shots.map((s) => s.narration)).toEqual(a.spec.shots.map((s) => s.narration));
  });
});

describe('operator title (alternatives)', () => {
  it('alternatives keep their own titles', () => {
    const b = generateStory({ id: 'e', topic: 'a reply to an unsent message', structure: 'unknown-signal', world: 'deep-array', seed: 1, title: 'The Unsent Reply' });
    expect(b.spec.alternatives!.every((a) => a.title !== 'The Unsent Reply')).toBe(true);
  });
});

describe('clock consistency', () => {
  it('sets show the same time as the timestamp overlay', async () => {
    const { clockLines, parseClock } = await import('../src/core/clock.js');
    expect(clockLines('03:54')).toEqual(['UTC  03:54:07', 'LOCAL 22:54:07']);
    expect(parseClock('nonsense', [2, 14])).toEqual([2, 14]);
    expect(parseClock('25:00', [2, 14])).toEqual([2, 14]);
    for (const w of ['deep-array', 'grid-control', 'polar-station'] as const) {
      const { spec, vars } = composeFilm({ id: 'c', archiveNumber: 3, topic: 't', structure: STRUCTURES['unknown-signal'], world: WORLDS[w], seed: 5 });
      const clocks = spec.shots.filter((s) => ['control-center', 'lab-interior'].includes(s.environment.template)).map((s) => s.environment.params.clock);
      expect(clocks.length, w).toBeGreaterThan(0);
      expect(new Set(clocks), w).toEqual(new Set([vars.hour]));
      expect(spec.shots[0].overlays.find((o) => o.kind === 'timestamp')?.text ?? vars.hour).toContain(vars.hour);
    }
  });
});
