/**
 * The characters of a shot, posed together (locomotion 2.0.0).
 *
 * A character may look at, point at or reach for another one (`@cast`, `@cast.head`, `@cast.hand`, …). That target is a
 * point of the other rig as it is posed now, so whoever was posed first read the other one as the step before had left
 * it: one frame late, and wrong by the whole pose after a jump in time (a resumed render, a sampled frame). Here every
 * character's cast targets are read before any final pose is applied, each from the other rig posed at the same time t.
 * The picture then depends on t alone, not on the frames before it or on the order of the cast.
 *
 * Characters that aim at each other (two, or a circle of more) have no first one to pose. Their targets are settled
 * together: from a first guess (each is posed for a reader further up the chain with its own target back on that reader at
 * the reader's standing point, `standing`: the plan's root and pelvis with the body upright), all of them are posed,
 * read, and every target moves RELAX of the way to where it was drawn, PASSES times. Half of the way, because two hands
 * that reach for each other would else change places in every pass; so they meet. The number of passes is fixed: the
 * result stays a function of t.
 */
import type * as THREE from 'three';
import type { BuildContext } from '../../render/runtime/context.js';

/** The cast targets of one character at one time: `@cast[.part]` → world point. */
export type CastReads = ReadonlyMap<string, THREE.Vector3>;

export interface StageMember {
  cast: string;
  /** the `@` targets of the actions that are active at t */
  refs(t: number): string[];
  /** pose the whole character at t (the matrices of its rig are current afterwards) */
  pose(t: number, reads: CastReads): void;
  /** the target `ref` on this character at t from its plan alone: standing upright on the planned pelvis */
  standing(ref: string, t: number): THREE.Vector3;
}

/**
 * How often the targets of characters that aim at each other are settled, and how far each time. Measured on pairs 1.0 to
 * 2.5 m apart and circles of three with 0, 6 and 16 passes: an arm that points is at most 6.1, 1.6 and 0.3° off its target,
 * a hand within arm's reach of the other 190, 53 and 33 mm. (Over 160 casts of any bodies, with 6: 1.7° and 68 mm.) From 8
 * passes on, hands that meet jerk as the reach begins (18 to 32 mm in 1/240 s; 15 mm with 6, as with a target that stands
 * still). With whole steps (RELAX 1) two hands miss each other however many passes there are.
 */
const PASSES = 6;
const RELAX = 0.5;

const castOf = (ref: string): string => ref.slice(1).split('.')[0];

const stages = new WeakMap<BuildContext, CastStage>();

export class CastStage {
  private readonly members = new Map<string, StageMember>();

  private constructor(private readonly ctx: BuildContext) {
    // one updater for the cast, at the place of its first character
    ctx.onUpdate((t) => {
      const settled = new Map<StageMember, CastReads>();
      const reads = [...this.members.values()].map((m) => [m, this.settle(m, t, settled)] as const);
      for (const [m, r] of reads) m.pose(t, r);
    });
  }

  static of(ctx: BuildContext): CastStage {
    let s = stages.get(ctx);
    if (!s) stages.set(ctx, (s = new CastStage(ctx)));
    return s;
  }

  add(m: StageMember): void {
    this.members.set(m.cast, m);
  }

  /** The characters that `m` aims at, at t. */
  private targets(m: StageMember, t: number): StageMember[] {
    const casts = new Set(m.refs(t).map(castOf));
    return [...this.members.values()].filter((x) => casts.has(x.cast));
  }

  /** Whether `m` aims at `to`, itself or through others. */
  private aimsAt(m: StageMember, to: StageMember, t: number): boolean {
    const seen = new Set<StageMember>();
    const open = this.targets(m, t);
    for (let x = open.pop(); x; x = open.pop()) {
      if (x === to) return true;
      if (!seen.has(x)) open.push(...this.targets(x, t));
      seen.add(x);
    }
    return false;
  }

  /** The cast targets that `m` is drawn with at t; `settled`: those known already. */
  private settle(m: StageMember, t: number, settled: Map<StageMember, CastReads>): CastReads {
    const known = settled.get(m);
    if (known) return known;
    const circle = [...this.members.values()].filter((x) => this.aimsAt(m, x, t) && this.aimsAt(x, m, t));
    let reads = new Map((circle.length ? circle : [m]).map((x) => [x, this.read(x, t, circle.length ? circle : [], [x], settled)]));
    for (let k = 0; circle.length && k < PASSES; k++) {
      for (const [x, r] of reads) x.pose(t, r);
      reads = new Map([...reads].map(([x, r]) => [x, new Map([...r].map(([ref, at]) => [ref, circle.some((c) => c.cast === castOf(ref)) ? at.clone().lerp(this.ctx.anchor(ref), RELAX) : at]))]));
    }
    for (const [x, r] of reads) settled.set(x, r);
    return settled.get(m)!;
  }

  /** The cast targets of `m` at t, as a first guess inside its `circle`; `chain`: the characters being read for, `m` last. */
  private read(m: StageMember, t: number, circle: readonly StageMember[], chain: readonly StageMember[], settled: Map<StageMember, CastReads>): Map<string, THREE.Vector3> {
    const out = new Map<string, THREE.Vector3>();
    const refs = m.refs(t);
    for (const other of this.targets(m, t)) {
      const back = chain.includes(other);
      if (!back) other.pose(t, circle.includes(other) ? this.read(other, t, circle, [...chain, other], settled) : this.settle(other, t, settled));
      for (const r of refs.filter((x) => castOf(x) === other.cast)) out.set(r, back ? other.standing(r, t) : this.ctx.anchor(r));
    }
    return out;
  }
}
