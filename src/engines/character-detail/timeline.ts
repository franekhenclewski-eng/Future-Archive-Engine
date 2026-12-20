/**
 * Deterministic checkpointed sequential evaluator (Stage III Part V, §7–§8; global stage 4): the timeline under the
 * hair dynamics and the secondary dynamics of the character detail engine.
 *
 * A sequence is frames 0 … frames − 1 at a fixed fps. A state is advanced by a pure `step(state, frame, inputs)`; the
 * state of frame f is the result of stepping frames 0 … f in order from the initial state, always. Checkpoints (exact
 * copies of the state after every K-th frame) and a cursor (the last evaluated frame) only shorten the run: evaluate(f)
 * resumes from the latest of them at or before f and steps forward. Because the same pure steps run on bit-identical
 * copies, random access gives bit-identical results to a sequential run, in any order, repeated, after reset() and in
 * another instance. Nothing else is remembered between evaluations.
 *
 * Checkpoints are keyed by a content key of every input: the sequence id, the simulation kind and version, its
 * parameters and a digest of every per-frame input (inputsDigest). Two instances with the same key may share a
 * CheckpointStore (their states are equal by construction); different keys never see each other's checkpoints.
 *
 * What the caller must guarantee (and the tests of every simulation on it check): `step` is pure (no hidden state,
 * no clock, no Math.random, does not mutate its input), `inputs(f)` depends on f only, `clone` copies exactly.
 */
import crypto from 'node:crypto';

export const TIMELINE_SCHEMA = 'fae.character-detail.timeline/1';
export const TIMELINE_VERSION = '1.0.0';

/** Everything a checkpointed simulation needs. Every field that can change a result is in the content key. */
export interface SequenceDefinition<State, Inputs> {
  /** the sequence (shot, take) the frames belong to */
  sequenceId: string;
  /** simulation kind (hair-guides, secondary …) and its version */
  kind: string;
  version: string;
  /** every parameter of the step (JSON-able: plain objects, arrays, numbers, strings, booleans, null) */
  params: unknown;
  /** digest of every per-frame input of the sequence (inputsDigest) */
  inputsHash: string;
  /** number of frames (0 … frames − 1) */
  frames: number;
  /** the state before frame 0 */
  initial: () => State;
  /** the inputs of one frame; a pure function of the frame index */
  inputs: (frame: number) => Inputs;
  /** pure: the state after `frame` from the state after frame − 1 (the initial state for frame 0). Must not mutate `state`. */
  step: (state: Readonly<State>, frame: number, inputs: Inputs) => State;
  /** exact deep copy (typed arrays copied bit for bit) */
  clone: (state: Readonly<State>) => State;
  /** bytes held by one state, for the checkpoint memory report (default: typed arrays found in the state) */
  bytes?: (state: Readonly<State>) => number;
}

export interface TimelineOptions<State> {
  /** checkpoint every K frames (K ≥ 1; default 12) */
  interval?: number;
  /** keep at most this many checkpoints of this key (the oldest frames are dropped first; default unlimited) */
  maxCheckpoints?: number;
  /** share checkpoints with other instances of the same content key */
  store?: CheckpointStore<State>;
}

export interface TimelineStats {
  /** evaluate() calls */
  evaluations: number;
  /** step() calls (the cost) */
  stepsRun: number;
  /** evaluations that resumed from a stored checkpoint */
  checkpointResumes: number;
  /** evaluations that resumed from the cursor (the previously evaluated frame) */
  cursorResumes: number;
  /** evaluations that started from the initial state */
  coldStarts: number;
  /** evaluations answered without a step (the frame was the cursor or a checkpoint) */
  exactHits: number;
  /** checkpoints held for this key */
  checkpoints: number;
  /** bytes held by those checkpoints */
  checkpointBytes: number;
  resets: number;
  /** most steps one evaluation ran */
  maxStepsPerEvaluation: number;
}

/** Checkpoints by content key and frame. Only states of the same key are ever read back. */
export class CheckpointStore<State> {
  private readonly byKey = new Map<string, Map<number, State>>();

  frames(key: string): number[] {
    return [...(this.byKey.get(key)?.keys() ?? [])].sort((a, b) => a - b);
  }

  get(key: string, frame: number): State | undefined {
    return this.byKey.get(key)?.get(frame);
  }

  set(key: string, frame: number, state: State): void {
    let m = this.byKey.get(key);
    if (!m) this.byKey.set(key, (m = new Map()));
    m.set(frame, state);
  }

  delete(key: string, frame: number): void {
    this.byKey.get(key)?.delete(frame);
  }

  clear(key?: string): void {
    if (key === undefined) this.byKey.clear();
    else this.byKey.delete(key);
  }

  /** keys with at least one checkpoint */
  keys(): string[] {
    return [...this.byKey.entries()].filter(([, m]) => m.size > 0).map(([k]) => k);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Content keys

type Hash = ReturnType<typeof crypto.createHash>;

/**
 * Writes a value into a hash canonically: numbers as their 8 IEEE-754 bytes (bit exact: 0.1 + 0.2 and 0.3 differ),
 * typed arrays as their bytes with a type tag, arrays and objects (sorted keys, undefined skipped) structurally.
 */
export function hashValue(h: Hash, v: unknown): void {
  if (v === null || v === undefined) {
    h.update(v === null ? 'n' : 'u');
    return;
  }
  if (typeof v === 'number') {
    const b = Buffer.allocUnsafe(9);
    b[0] = 0x64; // 'd'
    b.writeDoubleLE(v, 1);
    h.update(b);
    return;
  }
  if (typeof v === 'string') {
    h.update(`s${v.length}:`);
    h.update(v);
    return;
  }
  if (typeof v === 'boolean') {
    h.update(v ? 'T' : 'F');
    return;
  }
  if (ArrayBuffer.isView(v)) {
    const tag = v.constructor.name;
    h.update(`t${tag}${v.byteLength}:`);
    h.update(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
    return;
  }
  if (Array.isArray(v)) {
    h.update(`a${v.length}[`);
    for (const x of v) hashValue(h, x);
    h.update(']');
    return;
  }
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort();
    h.update(`o${keys.length}{`);
    for (const k of keys) {
      h.update(`k${k.length}:${k}`);
      hashValue(h, o[k]);
    }
    h.update('}');
    return;
  }
  throw new Error(`timeline: cannot hash a ${typeof v} (inputs must be plain data)`);
}

/** sha256 (hex) of a value, canonical (hashValue). */
export function digest(v: unknown): string {
  const h = crypto.createHash('sha256');
  hashValue(h, v);
  return h.digest('hex');
}

/** Digest of every per-frame input of a sequence: what a content key needs to cover. */
export function inputsDigest(frames: number, inputs: (frame: number) => unknown, extra?: unknown): string {
  const h = crypto.createHash('sha256');
  h.update(`frames${frames}`);
  for (let f = 0; f < frames; f++) hashValue(h, inputs(f));
  hashValue(h, extra ?? null);
  return h.digest('hex');
}

/** Content key of a sequence definition: sha256 over the schema, timeline version, ids, params and inputs hash. */
export function sequenceKey(def: Pick<SequenceDefinition<unknown, unknown>, 'sequenceId' | 'kind' | 'version' | 'params' | 'inputsHash' | 'frames'>): string {
  return digest({
    schema: TIMELINE_SCHEMA,
    timeline: TIMELINE_VERSION,
    sequenceId: def.sequenceId,
    kind: def.kind,
    version: def.version,
    params: def.params ?? null,
    inputsHash: def.inputsHash,
    frames: def.frames,
  });
}

/** Bytes of the typed arrays reachable from a value (default checkpoint accounting). */
export function typedBytes(v: unknown, seen = new Set<unknown>()): number {
  if (v === null || typeof v !== 'object' || seen.has(v)) return 0;
  seen.add(v);
  if (ArrayBuffer.isView(v)) return v.byteLength;
  let n = 0;
  if (Array.isArray(v)) for (const x of v) n += typedBytes(x, seen);
  else for (const x of Object.values(v as Record<string, unknown>)) n += typedBytes(x, seen);
  return n;
}

// ---------------------------------------------------------------------------------------------------------------
// Evaluator

/** A sequence evaluated frame by frame with checkpoints. evaluate(f) is a pure function of the definition and f. */
export class CheckpointedSimulation<State, Inputs = unknown> {
  readonly key: string;
  readonly interval: number;
  readonly frames: number;
  private readonly store: CheckpointStore<State>;
  private readonly maxCheckpoints: number;
  private cursor: { frame: number; state: State } | null = null;
  private s: TimelineStats = {
    evaluations: 0,
    stepsRun: 0,
    checkpointResumes: 0,
    cursorResumes: 0,
    coldStarts: 0,
    exactHits: 0,
    checkpoints: 0,
    checkpointBytes: 0,
    resets: 0,
    maxStepsPerEvaluation: 0,
  };

  constructor(
    private readonly def: SequenceDefinition<State, Inputs>,
    opts: TimelineOptions<State> = {},
  ) {
    if (!Number.isInteger(def.frames) || def.frames < 1) throw new Error(`timeline: a sequence needs at least one frame (got ${def.frames})`);
    if (!def.sequenceId) throw new Error('timeline: sequenceId is required');
    if (!/^[0-9a-f]{64}$/.test(def.inputsHash)) throw new Error('timeline: inputsHash must be a sha256 hex digest (inputsDigest)');
    const k = opts.interval ?? 12;
    if (!Number.isInteger(k) || k < 1) throw new Error(`timeline: checkpoint interval must be an integer ≥ 1 (got ${k})`);
    if (opts.maxCheckpoints !== undefined && !(Number.isInteger(opts.maxCheckpoints) && opts.maxCheckpoints >= 1)) throw new Error('timeline: maxCheckpoints must be an integer ≥ 1');
    this.interval = k;
    this.frames = def.frames;
    this.maxCheckpoints = opts.maxCheckpoints ?? Infinity;
    this.store = opts.store ?? new CheckpointStore<State>();
    this.key = sequenceKey(def);
  }

  /** The state after `frame` (a copy: changing it changes nothing here). */
  evaluate(frame: number): State {
    if (!Number.isInteger(frame) || frame < 0 || frame >= this.frames) throw new Error(`timeline: frame ${frame} outside 0 … ${this.frames - 1}`);
    this.s.evaluations++;
    if (this.cursor && this.cursor.frame === frame) {
      this.s.exactHits++;
      return this.def.clone(this.cursor.state);
    }
    // the latest checkpoint at or before the frame
    let from = -1;
    let state: State | null = null;
    for (let c = frame - (frame % this.interval); c >= 0; c -= this.interval) {
      const cp = this.store.get(this.key, c);
      if (cp !== undefined) {
        from = c;
        state = cp;
        break;
      }
    }
    if (from === frame && state !== null) {
      this.s.exactHits++;
      this.cursor = { frame, state: this.def.clone(state) };
      return this.def.clone(state);
    }
    if (this.cursor && this.cursor.frame < frame && this.cursor.frame > from) {
      from = this.cursor.frame;
      state = this.cursor.state;
      this.s.cursorResumes++;
    } else if (state !== null) this.s.checkpointResumes++;
    else this.s.coldStarts++;
    // step forward; `state` is never mutated (step is pure), so stored checkpoints stay intact
    let cur: State = state ?? this.def.initial();
    let steps = 0;
    for (let f = from + 1; f <= frame; f++) {
      cur = this.def.step(cur, f, this.def.inputs(f));
      steps++;
      if (f % this.interval === 0 && this.store.get(this.key, f) === undefined) this.putCheckpoint(f, cur);
    }
    this.s.stepsRun += steps;
    this.s.maxStepsPerEvaluation = Math.max(this.s.maxStepsPerEvaluation, steps);
    this.cursor = { frame, state: cur };
    return this.def.clone(cur);
  }

  /** States of frames a … b inclusive, evaluated in order (a sequential run). */
  evaluateRange(a: number, b: number): State[] {
    const out: State[] = [];
    for (let f = a; f <= b; f++) out.push(this.evaluate(f));
    return out;
  }

  /** Back to the sequence start: forgets the cursor and this key's checkpoints. Results do not change. */
  reset(): void {
    this.cursor = null;
    this.store.clear(this.key);
    this.s.resets++;
  }

  stats(): TimelineStats {
    let bytes = 0;
    const frames = this.store.frames(this.key);
    for (const f of frames) {
      const st = this.store.get(this.key, f)!;
      bytes += this.def.bytes ? this.def.bytes(st) : typedBytes(st);
    }
    return { ...this.s, checkpoints: frames.length, checkpointBytes: bytes };
  }

  /** frames with a checkpoint of this key */
  checkpointFrames(): number[] {
    return this.store.frames(this.key);
  }

  private putCheckpoint(f: number, st: State): void {
    this.store.set(this.key, f, this.def.clone(st));
    const frames = this.store.frames(this.key);
    while (frames.length > this.maxCheckpoints) this.store.delete(this.key, frames.shift()!);
  }
}
