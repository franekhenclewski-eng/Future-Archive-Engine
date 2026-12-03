import { describe, expect, it } from 'vitest';
import { analyzeTopic, generateProject, yearWords } from '../src/engines/story/generator.js';
import { validateSpec } from '../src/engines/story/validate.js';

describe('story generator (rule-based)', () => {
  it('extracts years and motifs from a topic', () => {
    const a = analyzeTopic('A radio operator in 1974 hears a transmission from a satellite that will launch in 2039');
    expect(a.year).toBe(1974);
    expect(a.anomalyYear).toBe(2039);
    expect(a.motifs).toContain('signal');
  });

  it('is deterministic for a topic', () => {
    const a = generateProject({ id: 'g-one', topic: 'An abandoned arctic research base where a machine appears overnight' });
    const b = generateProject({ id: 'g-one', topic: 'An abandoned arctic research base where a machine appears overnight' });
    expect(a.spec).toEqual(b.spec);
  });

  it.each([
    'An abandoned arctic research base where a machine appears overnight',
    'A radio operator in 1974 hears a transmission from a satellite that will launch in 2039',
    'The ocean starts glowing',
  ])('produces a draft that validates cleanly: %s', (topic) => {
    const r = generateProject({ id: 'g-test', topic, archiveNumber: 7 });
    expect(r.concepts).toHaveLength(3);
    expect(r.concepts[0].score).toBeGreaterThanOrEqual(r.concepts[1].score!);
    expect(validateSpec(r.spec).filter((i) => i.severity === 'error')).toEqual([]);
    // the impossible date must be consistent between narration and the 3D serial plate
    const plateYear = String(r.spec.shots.find((s) => s.props.some((p) => p.asset === 'unit7'))!.props.find((p) => p.asset === 'unit7')!.params.assembled);
    expect(r.spec.shots[6].narration[0].text).toContain(plateYear.split(' / ')[1]);
    expect(r.analysis.anomalyYear).toBeGreaterThan(2030);
    // station name and dates baked into the set and props match the story
    const station = r.spec.setting.location.split(' Station')[0];
    for (const sh of r.spec.shots.filter((x) => x.environment.template === 'lab-interior')) {
      expect(sh.environment.params.station).toBe(station);
      expect(sh.environment.params.originYear).toBe(String(r.analysis.anomalyYear));
    }
    const note = r.spec.shots.flatMap((x) => x.props).find((p) => p.asset === 'teleprinter-note')!;
    expect(note.params.station).toBe(station);
    expect(String(note.params.date)).toMatch(new RegExp(`\\.${r.analysis.year}$`));
  });

  it('spells years for TTS', () => {
    expect(yearWords(1987)).toBe('nineteen eighty-seven');
    expect(yearWords(2031)).toBe('twenty thirty-one');
    expect(yearWords(1905)).toBe('nineteen oh five');
    expect(yearWords(2004)).toBe('two thousand four');
  });
});
