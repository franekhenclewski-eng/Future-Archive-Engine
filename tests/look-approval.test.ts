/**
 * Clothing and hair in productions (cast[].appearance, decision D7) and the look approval that gates them (D8).
 * docs/character-system/PRODUCTION_APPEARANCE.md.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseProductionSpec, type ProductionSpec } from '../src/core/schema.js';
import { projectDir } from '../src/core/paths.js';
import { PROTECTED_PRODUCTIONS } from '../src/core/delivery.js';
import { castAppearanceIssues, loadLookApprovals, lookApprovalKey, PRODUCTION_RENDERERS_DRAW_APPEARANCE, readAppearanceFile, type LookApprovals } from '../src/engines/character/index.js';

const load = (id: string): ProductionSpec => parseProductionSpec(JSON.parse(fs.readFileSync(path.join(projectDir(id), 'project.json'), 'utf8')));
const BODY = 'config/characters/testbed/testbed-operator-athletic.json';

function withAppearance(spec: ProductionSpec, appearance: object, body: string | null = BODY): { spec: ProductionSpec; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fae-look-'));
  const file = path.join(dir, 'appearance.json');
  fs.writeFileSync(file, JSON.stringify(appearance));
  const cast = spec.cast.map((m, i) => (i === 0 ? { ...m, ...(body ? { body } : { body: undefined }), appearance: file } : m));
  return { spec: { ...spec, cast }, file };
}

const LOOK = { id: 'operator-look', items: ['male_worksuit01', 'shoes02', 'short02'], skin: 'young_caucasian_male', eyes: 'brown' };
const approval = (file: string, key: string): LookApprovals => ({
  schema: '0.1.0',
  approvals: [{ character: BODY, appearance: file, key, approvedBy: 'owner', date: '2026-12-07', sheets: [] }],
});

describe('cast appearance (D7) and look approval (D8)', () => {
  it('ships with no approvals: nothing is approved on the owner’s behalf', () => {
    expect(loadLookApprovals().approvals).toEqual([]);
  });

  it('is refused in the protected productions', () => {
    const archive = load(PROTECTED_PRODUCTIONS[0]);
    const { spec } = withAppearance(archive, LOOK);
    expect(castAppearanceIssues(spec, PROTECTED_PRODUCTIONS).join()).toMatch(/protected production/);
  });

  it('needs a generated body', () => {
    const { spec } = withAppearance(load('testbed-generated-body'), LOOK, null);
    expect(castAppearanceIssues(spec, PROTECTED_PRODUCTIONS).join()).toMatch(/cast\[\]\.body/);
  });

  it('checks the items against the catalogue', () => {
    const { spec } = withAppearance(load('testbed-generated-body'), { ...LOOK, items: ['no-such-item'] });
    expect(castAppearanceIssues(spec, PROTECTED_PRODUCTIONS).length).toBe(1);
  });

  it('is refused without an approval, and names the key to record', () => {
    const { spec, file } = withAppearance(load('testbed-generated-body'), LOOK);
    const key = lookApprovalKey(JSON.parse(fs.readFileSync(BODY, 'utf8')), readAppearanceFile(file));
    const issues = castAppearanceIssues(spec, PROTECTED_PRODUCTIONS, { schema: '0.1.0', approvals: [] });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/look not approved/);
    expect(issues[0]).toContain(key);
  });

  it('an approval for other inputs does not count: a colour change needs a new one', () => {
    const { spec, file } = withAppearance(load('testbed-generated-body'), LOOK);
    const key = lookApprovalKey(JSON.parse(fs.readFileSync(BODY, 'utf8')), readAppearanceFile(file));
    const recoloured = lookApprovalKey(JSON.parse(fs.readFileSync(BODY, 'utf8')), { ...readAppearanceFile(file), colours: { hair: '#3a2a1a' } });
    expect(recoloured).not.toBe(key);
    const issues = castAppearanceIssues(spec, PROTECTED_PRODUCTIONS, approval(file, recoloured));
    expect(issues[0]).toMatch(/other inputs or versions/);
  });

  it('an approved look is still refused while the production renderers do not draw it, never swapped for the costume', () => {
    expect(PRODUCTION_RENDERERS_DRAW_APPEARANCE).toBe(false);
    const { spec, file } = withAppearance(load('testbed-generated-body'), LOOK);
    const key = lookApprovalKey(JSON.parse(fs.readFileSync(BODY, 'utf8')), readAppearanceFile(file));
    const issues = castAppearanceIssues(spec, PROTECTED_PRODUCTIONS, approval(file, key));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/approved .*do not draw/);
  });

  it('wear is part of the key: an approval of the clean look does not count once wear is raised (wear is drawn)', () => {
    const character = JSON.parse(fs.readFileSync(BODY, 'utf8'));
    const clean = lookApprovalKey(character, LOOK as never);
    // the key of a clean look has no wear in it: no wear and wear 0 are the same look. It was 33c3c2a548549218 until
    // appearance 0.5.0; the key names the appearance version, and 0.5.1 changed nothing else in it
    expect(clean).toBe('51d841873d79977b');
    expect(lookApprovalKey(character, { ...LOOK, wear: 0 } as never)).toBe(clean);
    const worn = lookApprovalKey(character, { ...LOOK, wear: 0.5 } as never);
    expect(worn).not.toBe(clean);
    expect(lookApprovalKey(character, { ...LOOK, wear: 1 } as never)).not.toBe(worn);
    const { spec, file } = withAppearance(load('testbed-generated-body'), { ...LOOK, wear: 0.5 });
    const issues = castAppearanceIssues(spec, PROTECTED_PRODUCTIONS, approval(file, clean));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/look not approved .*other inputs or versions/);
    expect(issues[0]).toContain(worn);
  });

  it('the key is stable for unchanged inputs', () => {
    const spec = JSON.parse(fs.readFileSync(BODY, 'utf8'));
    expect(lookApprovalKey(spec, LOOK as never)).toBe(lookApprovalKey(spec, { ...LOOK } as never));
  });
});
