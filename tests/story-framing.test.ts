/**
 * Every shot the story engine stages keeps its required characters in the portrait frame (pure projection at the
 * start and end of each camera move). The runtime preflight (`fae framing`) remains the authority — it also knows
 * animation and occlusion — but this catches staging mistakes for every structure × world without a browser.
 */
import { describe, expect, it } from 'vitest';
import { generateStory, STRUCTURES, WORLDS } from '../src/engines/story/index.js';
import { projectPoint, type Vec3 } from '../src/core/framing.js';
import { resolveAnchor } from '../src/engines/render/index.js';
import { frontalFaceIssues } from '../src/engines/story/faces.js';

describe('story engine framing', () => {
  it('required characters are in frame in every generated shot with a dolly or static camera', () => {
    const problems: string[] = [];
    let checked = 0;
    for (const world of Object.keys(WORLDS))
      for (const structure of Object.keys(STRUCTURES)) {
        const r = generateStory({ id: 'framing-test', topic: 'a signal at night', seed: 7, structure, world });
        for (const shot of r.spec.shots) {
          const rig = shot.camera.rig;
          if (rig.type !== 'dolly' && rig.type !== 'static') continue;
          const env = shot.environment.template;
          const ends = rig.type === 'dolly' ? [rig.from, rig.to] : [{ position: rig.position, target: rig.target }];
          for (const c of shot.characters) {
            if ((c.framing ?? 'required') !== 'required' || typeof c.at === 'string' || c.actions.some((a) => a.clip === 'walk')) continue;
            checked++;
            const feet = resolveAnchor(env, c.at) as Vec3;
            const seen = ends.some((e) => {
              const q = projectPoint(resolveAnchor(env, e.position) as Vec3, resolveAnchor(env, e.target) as Vec3, shot.camera.lens, [feet[0], feet[1] + 1.4, feet[2]]);
              return q.inFront && Math.abs(q.x) <= 1 && Math.abs(q.y) <= 1;
            });
            if (!seen) problems.push(`${world}/${structure} ${shot.id} (${shot.story?.intent}) ${c.cast}`);
          }
        }
      }
    expect(checked).toBeGreaterThan(50);
    expect(problems).toEqual([]);
  });

  it('no generated shot is a frontal close-up of an uncovered face', () => {
    const found: string[] = [];
    for (const world of Object.keys(WORLDS))
      for (const structure of Object.keys(STRUCTURES)) {
        const r = generateStory({ id: 'faces-test', topic: 'a signal at night', seed: 7, structure, world });
        for (const i of frontalFaceIssues(r.spec)) found.push(`${world}/${structure} ${i.shot}: ${i.message.slice(0, 60)}`);
      }
    expect(found).toEqual([]);
  });
});
