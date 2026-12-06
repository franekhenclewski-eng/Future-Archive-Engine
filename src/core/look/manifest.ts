/**
 * Look library manifests — the shared contract of every reusable rendering component (lighting rig, PBR material,
 * atmosphere profile, camera profile, grade profile, look preset).
 *
 * A component is addressed as `id@MAJOR.MINOR.PATCH` and a published version is immutable: tests/look.test.ts hashes
 * the content of every component and compares it with src/core/look/snapshots.json, so changing a component that a
 * production may use fails CI until it is published as a new version (or the snapshot is updated on purpose, with a
 * changelog entry). Productions pin exact versions in their spec (`look`), so a new version never changes an
 * existing film. Nothing in the library is applied unless a spec asks for it: ARCHIVE 001–003 use none of it.
 */
export type LookKind = 'lighting' | 'material' | 'atmosphere' | 'camera' | 'grade' | 'falloff' | 'bloom-clamp' | 'look';

/** How a renderer reproduces a component: natively, approximately (documented difference) or not at all. */
export type RendererSupport = 'native' | 'approximate' | 'none';

export interface ComponentMeta {
  id: string;
  version: string;
  kind: LookKind;
  description: string;
  /** Other components this one needs, as `id@version` (a look preset depends on its parts). */
  dependencies: string[];
  renderers: { threejs: RendererSupport; cycles: RendererSupport };
  /** What differs between the renderers, in one sentence (docs/RENDERER_COMPATIBILITY.md has the full table). */
  notes?: string;
  /** experimental components are refused by the validator in ARCHIVE productions (src/core/look/validate.ts). */
  status: 'stable' | 'experimental';
}

export const LOOK_REF = /^([a-z0-9]+(?:-[a-z0-9]+)*)@(\d+\.\d+\.\d+)$/;

export const refOf = (c: { id: string; version: string }) => `${c.id}@${c.version}`;

export function parseRef(ref: string): { id: string; version: string } {
  const m = LOOK_REF.exec(ref);
  if (!m) throw new Error(`invalid look component reference "${ref}" (expected id@MAJOR.MINOR.PATCH)`);
  return { id: m[1], version: m[2] };
}

/** A registry of one kind of component, keyed by `id@version`. */
export class Registry<T extends ComponentMeta> {
  private items = new Map<string, T>();
  constructor(readonly kind: LookKind) {}
  add(c: T): this {
    if (c.kind !== this.kind) throw new Error(`${refOf(c)} is a ${c.kind}, not a ${this.kind}`);
    parseRef(refOf(c));
    if (this.items.has(refOf(c))) throw new Error(`duplicate ${this.kind} ${refOf(c)}`);
    this.items.set(refOf(c), c);
    return this;
  }
  get(ref: string): T | undefined {
    return this.items.get(ref);
  }
  require(ref: string): T {
    const c = this.items.get(ref);
    if (!c) throw new Error(`unknown ${this.kind} "${ref}" (known: ${[...this.items.keys()].join(', ')})`);
    return c;
  }
  all(): T[] {
    return [...this.items.values()];
  }
  /** Latest version of an id (for documentation and tooling only; specs always pin a version). */
  latest(id: string): T | undefined {
    const v = this.all().filter((c) => c.id === id);
    const key = (s: string) =>
      s
        .split('.')
        .map((n) => n.padStart(6, '0'))
        .join('.');
    return v.sort((a, b) => (key(a.version) < key(b.version) ? 1 : -1))[0];
  }
}
