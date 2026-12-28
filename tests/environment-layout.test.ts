import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { environments, resolveAnchor, LAB_CONSOLE, labSurfaces } from '../src/engines/render/index.js';

describe('environment foundation: versions and surfaces from layout data', () => {
  it('gives every set a semver version', () => {
    for (const e of Object.values(environments)) expect(e.version, e.id).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('derives the lab console surfaces from the layout numbers', () => {
    const s = labSurfaces();
    expect(s.consoleDeskEdge.height).toBeCloseTo(0.9, 6);
    expect(s.consoleKeyboard.height).toBeCloseTo(0.9325, 6);
    expect(s.consoleKeyboard.point).toEqual([LAB_CONSOLE.keyboard.centre[0], 0.9325, LAB_CONSOLE.keyboard.centre[2]]);
    expect(s.consoleKneeSpace.height).toBeCloseTo(0.85, 6);
    expect(environments['lab-interior'].surfaces).toEqual(s);
  });

  it('has the terminal behind the keyboard of its console', () => {
    // regression: the housing (its front is the anchor) stood over the back 18 of the keyboard's 20 cm, and the hands of who typed were in it
    const { centre, size } = LAB_CONSOLE.keyboard;
    expect(resolveAnchor('lab-interior', 'terminal')[0]).toBeLessThan(centre[0] - size[0] / 2);
  });

  it('resolves a surface wherever an anchor is accepted, anchors first', () => {
    expect(resolveAnchor('lab-interior', 'consoleKeyboard')).toEqual(labSurfaces().consoleKeyboard.point);
    expect(resolveAnchor('lab-interior', 'console')).toEqual([-3.75, 0, -0.6]);
    expect(() => resolveAnchor('control-center', 'consoleKeyboard')).toThrow(/Unknown anchor/);
  });

  it('builds the console from the layout data, not from its own copy of the numbers', () => {
    const src = fs.readFileSync('src/engines/render/runtime/environments/lab.ts', 'utf8');
    expect(src).toMatch(/import \{ LAB_CONSOLE \} from '\.\.\/\.\.\/library\/layouts\/lab-interior\.js'/);
    expect(src).not.toMatch(/-3\.7, 0\.915, -0\.25/);
    expect(src).not.toMatch(/const deskX0 = -4\.4/);
  });
});
