/**
 * Straight flights of steps: the one table of treads that the set builders draw (runtime/kit/architecture.ts stairs())
 * and that the floor table gives to feet (floors.ts). A tread is the top surface of one step, its nosing included, so a
 * foot that is planned on it stands on what the picture shows.
 */

/**
 * Depth of one step and the riser a flight aims at (m); the number of steps is what divides its rise best. 0.3 m hold the
 * ball of every boot of the library also on the way down, its heel in front of the riser behind it: with 0.27 m the
 * boots of the two largest identities (334 and 343 mm) had their ball on the edge.
 */
const STAIR_RUN = 0.3;
const STAIR_RISER = 0.18;
/** Depth of one step in the sets of the productions pinned to legacy locomotion (BuildContext.pinnedSet); goes with the pin. */
const PINNED_RUN = 0.27;
/** A tread sticks out this far over the one below it, and reaches as far under the next one (m). */
const NOSING = 0.01;
/** Thickness of the side beams (m), centred on the ends of the treads: the outer half of one is no place to stand. */
export const STRINGER = 0.03;

/** One flight: its base (the foot of the first riser), the way up (rad, 0 = +z), its whole rise and its width. */
export interface Flight {
  base: [x: number, y: number, z: number];
  heading: number;
  rise: number;
  width: number;
  /** as the pinned films were drawn: steps PINNED_RUN deep, the last one sticking out like the others */
  pinned?: true;
}

/** The top of one step in the frame of its flight: height over the base, and from where to where along the way up (m). */
export interface Step {
  y: number;
  from: number;
  to: number;
}

/** The number of steps of a flight that rises `rise` m. */
export const stepCount = (rise: number): number => Math.round(rise / STAIR_RISER);

/** Length of a flight on the floor (m). */
export const flightLength = (rise: number, pinned = false): number => stepCount(rise) * (pinned ? PINNED_RUN : STAIR_RUN);

/** The steps of a flight that rises `rise` m, from the lowest up. The last one is level with the floor it reaches, and ends at its edge. */
export function flightSteps(rise: number, pinned = false): Step[] {
  const n = stepCount(rise);
  const run = pinned ? PINNED_RUN : STAIR_RUN;
  return Array.from({ length: n }, (_, i) => ({ y: ((i + 1) * rise) / n, from: i * run - NOSING, to: (i + 1) * run + (i < n - 1 || pinned ? NOSING : 0) }));
}

/** A tread in the world: its height and its rectangle (floors.ts Shape `turned`: centre, size, turn about the vertical). */
export interface Tread {
  y: number;
  shape: { turned: [cx: number, cz: number, w: number, d: number, turn: number] };
}

/** The treads of a flight where the set has it, from the lowest up. */
export function stairTreads({ base: [x, y, z], heading, rise, width, pinned }: Flight): Tread[] {
  return flightSteps(rise, pinned).map((s) => {
    const mid = (s.from + s.to) / 2;
    return { y: y + s.y, shape: { turned: [x + Math.sin(heading) * mid, z + Math.cos(heading) * mid, width - STRINGER, s.to - s.from, heading] } };
  });
}
