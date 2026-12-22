/**
 * The characters of a shot, posed together (locomotion 2.0.0).
 *
 * A character may look at, point at or reach for another one (`@cast`, `@cast.head`, `@cast.hand`, …). That target is a
 * point of the other rig as it is posed now, so whoever was posed first read the other one as the step before had left
 * it: one frame late, and wrong by the whole pose after a jump in time (a resumed render, a sampled frame). Here every
 * character's cast targets are read before any final pose is applied, each from the other rig posed at the same time t.
 * The picture then depends on t alone, not on the frames before it or on the order of the cast.
 *
 * Characters that aim at each other: while one is posed for a reader further up the chain, its own target on that reader
 * is the reader's standing point (`standing`: the plan's root and pelvis with the body upright). It only turns the head
 * or arm that aims back; both final poses then read the other one posed.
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

const stages = new WeakMap<BuildContext, CastStage>();

export class CastStage {
  private readonly members = new Map<string, StageMember>();

  private constructor(private readonly ctx: BuildContext) {
    // one updater for the cast, at the place of its first character
    ctx.onUpdate((t) => {
      const reads = [...this.members.values()].map((m) => [m, this.read(m, t, [m.cast])] as const);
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

  /** The cast targets of `m` at t; `chain`: the characters being read for, `m` last. */
  private read(m: StageMember, t: number, chain: readonly string[]): CastReads {
    const out = new Map<string, THREE.Vector3>();
    const refs = m.refs(t);
    for (const [cast, other] of this.members) {
      const mine = refs.filter((r) => r.slice(1).split('.')[0] === cast);
      if (!mine.length) continue;
      const back = chain.includes(cast);
      if (!back) other.pose(t, this.read(other, t, [...chain, cast]));
      for (const r of mine) out.set(r, back ? other.standing(r, t) : this.ctx.anchor(r));
    }
    return out;
  }
}
