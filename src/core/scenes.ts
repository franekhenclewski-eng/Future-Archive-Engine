/**
 * Which shots are one scene: those that share an environment template with equal params (they need not be adjacent).
 * The production plan's scenes (src/pipeline/production-plan.ts deriveScenes) and the seed of the set group by the same key.
 */
import { sortedJson } from './canonical.js';
import { shotSeed } from './math.js';
import type { ProductionSpec, ShotSpec } from './schema.js';

/** The set of a shot as one key: shots of one film with equal keys are one scene. */
export const sceneKeyOf = (shot: Pick<ShotSpec, 'environment'>): string => sortedJson({ template: shot.environment.template, params: shot.environment.params });

/** The index of the first shot of the scene that shot `index` belongs to. */
export function firstOfScene(spec: Pick<ProductionSpec, 'shots'>, index: number): number {
  const key = sceneKeyOf(spec.shots[index]);
  return spec.shots.findIndex((s) => sceneKeyOf(s) === key);
}

/**
 * The seed of what stands in a shot: the dressing of the set, its props, its materials and the dunes of its open ground.
 * It is the seed of the first shot of the scene, so a cut inside a scene shows the same place. What moves or belongs to
 * the camera (handheld, particles in the air, sampling noise) keeps the seed of the shot (math.ts shotSeed).
 */
export const setSeedOf = (spec: Pick<ProductionSpec, 'shots' | 'seed'>, index: number): number => shotSeed(spec.seed, firstOfScene(spec, index));
