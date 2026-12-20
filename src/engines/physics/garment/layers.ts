/**
 * Layer order of the garments on one character (Stage III Part II, global stage 4). The order of two garments is an
 * explicit relation, or else follows from their layer classes; it is never read from where the meshes are. Two garments
 * of the same class that overlap with no relation between them are an issue the caller must resolve, not a guess.
 */
import { LAYER_CLASSES, LayerRelationSchema, layerRank, type LayerClass, type LayerIssue, type LayerRelation, type LayerRelationInput } from './contracts.js';

export interface LayeredGarment {
  id: string;
  layer: LayerClass;
}

export interface LayerPlan {
  /** one relation per ordered pair */
  relations: LayerRelation[];
  /** garment ids, innermost first (a topological order of the relations; ties by class rank, then id) */
  order: string[];
  issues: LayerIssue[];
}

/**
 * @param overlaps pairs of garments that share covered body and so need an order. Default: every pair.
 */
export function resolveLayers(garments: LayeredGarment[], explicit: LayerRelationInput[] = [], overlaps?: Array<[string, string]>): LayerPlan {
  const issues: LayerIssue[] = [];
  const byId = new Map(garments.map((g) => [g.id, g]));
  const relations: LayerRelation[] = [];
  const have = new Map<string, LayerRelation>();
  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  for (const raw of explicit) {
    const r = LayerRelationSchema.parse({ ...raw, source: raw.source ?? 'explicit' });
    const missing = [r.inner, r.outer].filter((g) => !byId.has(g));
    if (missing.length) {
      issues.push({ kind: 'unknown-garment', message: `layer relation ${r.inner} under ${r.outer} names garments that are not worn: ${missing.join(', ')}`, garments: missing });
      continue;
    }
    if (r.inner === r.outer) {
      issues.push({ kind: 'cycle', message: `a garment cannot be under itself: ${r.inner}`, garments: [r.inner] });
      continue;
    }
    const k = pairKey(r.inner, r.outer);
    const prev = have.get(k);
    if (prev && prev.inner !== r.inner) {
      issues.push({ kind: 'cycle', message: `contradicting relations between ${r.inner} and ${r.outer}`, garments: [r.inner, r.outer] });
      continue;
    }
    if (prev) continue;
    const ci = layerRank(byId.get(r.inner)!.layer),
      co = layerRank(byId.get(r.outer)!.layer);
    if (ci > co)
      issues.push({
        kind: 'class-contradiction',
        message: `explicit relation puts ${r.inner} (${byId.get(r.inner)!.layer}) under ${r.outer} (${byId.get(r.outer)!.layer}) against their layer classes; the explicit relation is used`,
        garments: [r.inner, r.outer],
      });
    have.set(k, r);
    relations.push(r);
  }
  const pairs: Array<[string, string]> = overlaps ?? garments.flatMap((a, i) => garments.slice(i + 1).map((b) => [a.id, b.id] as [string, string]));
  for (const [a, b] of pairs) {
    if (!byId.has(a) || !byId.has(b) || a === b || have.has(pairKey(a, b))) continue;
    const ra = layerRank(byId.get(a)!.layer),
      rb = layerRank(byId.get(b)!.layer);
    if (ra === rb) {
      issues.push({
        kind: 'ambiguous-order',
        message: `${a} and ${b} are both ${byId.get(a)!.layer} and overlap, with no relation between them: state which is under the other`,
        garments: [a, b].sort(),
      });
      continue;
    }
    const r = LayerRelationSchema.parse({ inner: ra < rb ? a : b, outer: ra < rb ? b : a, source: 'layer-class' });
    have.set(pairKey(a, b), r);
    relations.push(r);
  }
  // topological order, innermost first
  const under = new Map<string, Set<string>>(garments.map((g) => [g.id, new Set<string>()]));
  for (const r of relations) under.get(r.outer)!.add(r.inner);
  const order: string[] = [];
  const left = new Set(garments.map((g) => g.id));
  const rank = (id: string) => layerRank(byId.get(id)!.layer);
  while (left.size) {
    const ready = [...left].filter((id) => [...under.get(id)!].every((u) => !left.has(u))).sort((x, y) => rank(x) - rank(y) || (x < y ? -1 : 1));
    if (!ready.length) {
      const cyc = [...left].sort();
      issues.push({ kind: 'cycle', message: `layer relations form a cycle among ${cyc.join(', ')}`, garments: cyc });
      order.push(...cyc);
      break;
    }
    order.push(ready[0]);
    left.delete(ready[0]);
  }
  relations.sort((p, q) => (p.inner + '|' + p.outer < q.inner + '|' + q.outer ? -1 : 1));
  return { relations, order, issues };
}

export { LAYER_CLASSES };
