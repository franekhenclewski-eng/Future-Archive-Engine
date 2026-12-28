/**
 * What the picture of a character's feet is judged by, read from its finished asset (model.glb): where the sampled sole
 * vertices of each boot lie in the sole frame. They are taken in the bind pose, in which the sole is level and the plan's foot
 * is measured, by the rule every reader of a drawn foot uses (gait/sole.ts). The locomotion plan carries them
 * (gait/body.ts), and the foot-contact metrics compare the drawn boot of both renderers with them: a renderer that draws a
 * boot away from its leg cannot be its own reference.
 */
import { characterSystem } from '../character/index.js';
import { elements, readGlb, type V } from './identity-knee.js';

const { chooseVertices, RIGID } = characterSystem.footSole;
const SIDES = ['L', 'R'] as const;
type Side = (typeof SIDES)[number];

export interface IdentitySole {
  /** per side and group the vertices' [x to the character's left, y up, z forward] from under the ankle (m) */
  sole: Record<Side, Record<'heel' | 'foot' | 'toe', V[]>>;
}

const round = (v: number, digits: number) => Math.round(v * 10 ** digits) / 10 ** digits + 0;

/** `foot`: the asset's measured foot (measurements.json, legs.measure). */
export function identitySole(file: string, bytes: Uint8Array, foot: { ankleSole: number; heelPivot: [number, number]; mtp: [number, number] }): IdentitySole {
  const { g, bin } = readGlb(file, bytes);
  /** the heads of the bones in the bind pose (a bone's head is the origin of its inverse bind matrix) */
  const heads = new Map<string, V>();
  /** the skinned vertices by mesh, each with the bones it follows */
  const skins: Array<{ pos: V[]; joints: number[][]; weights: number[][]; names: string[] }> = [];
  for (const n of g.nodes) {
    if (n.mesh === undefined || n.skin === undefined) continue;
    const skin = g.skins[n.skin];
    const names: string[] = skin.joints.map((j: number) => g.nodes[j].name);
    elements(g, bin, skin.inverseBindMatrices).forEach((m, i) => heads.set(names[i], [0, 4, 8].map((c) => -(m[c] * m[12] + m[c + 1] * m[13] + m[c + 2] * m[14])) as V));
    for (const { attributes: a } of g.meshes[n.mesh].primitives)
      skins.push({ pos: elements(g, bin, a.POSITION) as V[], joints: elements(g, bin, a.JOINTS_0), weights: elements(g, bin, a.WEIGHTS_0), names });
  }
  const head = (name: string): V => {
    const p = heads.get(name);
    if (!p) throw new Error(`${file}: no mesh is bound to ${name}`);
    return p;
  };
  const out = { sole: {} } as IdentitySole;
  for (const side of SIDES) {
    const ankle = head(`foot.${side}`);
    const rest: Array<Parameters<typeof chooseVertices>[0][number]> = [];
    for (const { pos, joints, weights, names } of skins) {
      const part = names.map((x) => (x === `foot.${side}` ? 1 : /^toe\d-\d\./.test(x) && x.endsWith(`.${side}`) ? 2 : 0));
      pos.forEach((p, i) => {
        const w = [0, 0, 0];
        joints[i].forEach((j, c) => (w[part[j]] += weights[i][c]));
        if (w[1] + w[2] < 0.5) return;
        rest.push({ p: [p[0] - ankle[0], p[1] - ankle[1] + foot.ankleSole, p[2] - ankle[2]], segment: w[2] > w[1] ? 'toe' : 'foot', rigid: Math.max(w[1], w[2]) >= RIGID });
      });
    }
    const { sole } = chooseVertices(rest, foot, side);
    if (sole.heel.length !== 2 || sole.foot.length !== 4 || sole.toe.length !== 4) throw new Error(`${file}: the ${side} boot has no sole with four corners per segment`);
    const at = (list: ReadonlyArray<{ p: V }>) => list.map(({ p }) => p.map((v) => round(v, 5)) as V);
    out.sole[side] = { heel: at(sole.heel), foot: at(sole.foot), toe: at(sole.toe) };
  }
  return out;
}
