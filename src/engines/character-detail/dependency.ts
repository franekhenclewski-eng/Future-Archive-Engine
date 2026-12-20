/**
 * Render/simulation dependency graph and detail classes (Stage III Part V, §3; global stage 4). Nodes are the
 * DETAIL_COMPONENTS (their render) and `<component>:simulation` for the simulated ones; an edge `from → to` says `to`
 * needs `from`:
 *
 * - render-input: `from`'s geometry or state is an input of `to` (lashes sit on the eyelid skin and follow the eyes;
 *   rendered hair is the output of the hair simulation);
 * - simulation-input / collider: a simulation reads `from`'s state, or collides against it;
 * - shadow: `from` casts a shadow onto `to`;
 * - occludes: `from` hides part of `to` (the lips the mouth interior).
 *
 * Render-input, simulation-input and collider edges order the evaluation of a frame and must be acyclic (a cycle
 * throws). Shadow and occludes edges are resolved in the render pass after all geometry exists, so they never order
 * evaluation (mutual occlusion is normal) and are left out of the cycle test.
 *
 * planDetail assigns every component exactly one DETAIL_CLASS, keeping render detail apart from simulation detail, and
 * propagates needs along the edges to a fixpoint (needs only grow, so it terminates even with shadow loops).
 */
import { DETAIL_COMPONENTS, type ComponentPlan, type ComponentVisibility, type DependencyEdge, type DependencyKind, type DetailClass, type DetailComponent, type LodLevel } from './contracts.js';
import { levelForPx } from './lod.js';

/** Components that have a simulation node. */
export const SIMULATED_COMPONENTS: readonly DetailComponent[] = ['hair', 'clothing'];
export const SIM_SUFFIX = ':simulation';
export const simNode = (c: DetailComponent): string => `${c}${SIM_SUFFIX}`;
export const ORDERING_KINDS: readonly DependencyKind[] = ['render-input', 'simulation-input', 'collider'];

const e = (from: string, to: string, kind: DependencyKind): DependencyEdge => ({ from, to, kind });

/** The default graph of the MakeHuman head and body with hair, garments and equipment. */
export const DEFAULT_DEPENDENCIES: readonly DependencyEdge[] = [
  // placement: lashes on the eyelids, following the eyes; brows on the brow skin; hair roots on the scalp
  e('eyes', 'eyelashes', 'render-input'),
  e('face-skin', 'eyelashes', 'render-input'),
  e('face-skin', 'eyebrows', 'render-input'),
  e('scalp', 'hair', 'render-input'),
  // simulated components are drawn from their simulation
  e(simNode('hair'), 'hair', 'render-input'),
  e(simNode('clothing'), 'clothing', 'render-input'),
  e('body-skin', 'clothing', 'render-input'),
  // the hair simulation: roots follow the scalp; it collides with the head, the body, garments and equipment
  e('scalp', simNode('hair'), 'simulation-input'),
  e('scalp', simNode('hair'), 'collider'),
  e('face-skin', simNode('hair'), 'collider'),
  e('ears', simNode('hair'), 'collider'),
  e('body-skin', simNode('hair'), 'collider'),
  e('clothing', simNode('hair'), 'collider'),
  e('equipment', simNode('hair'), 'collider'),
  // the garment simulation collides with the body and the hands
  e('body-skin', simNode('clothing'), 'collider'),
  e('hands', simNode('clothing'), 'collider'),
  // the mouth interior is hidden by the lips and cheeks while the jaw is closed
  e('face-skin', 'teeth', 'occludes'),
  e('face-skin', 'tongue', 'occludes'),
  e('face-skin', 'oral-cavity', 'occludes'),
  e('teeth', 'tongue', 'occludes'),
  e('hair', 'scalp', 'occludes'),
  e('hair', 'ears', 'occludes'),
  e('equipment', 'hair', 'occludes'),
  // shadows onto the face
  e('hair', 'face-skin', 'shadow'),
  e('equipment', 'face-skin', 'shadow'),
  e('eyelashes', 'eyes', 'shadow'),
  e('clothing', 'body-skin', 'shadow'),
];

export interface GraphNode {
  name: string;
  component: DetailComponent;
  simulation: boolean;
}

/** Parse a node name (throws on a name that is neither a component nor the simulation of a simulated component). */
export function parseNode(name: string): GraphNode {
  const sim = name.endsWith(SIM_SUFFIX);
  const c = (sim ? name.slice(0, -SIM_SUFFIX.length) : name) as DetailComponent;
  if (!DETAIL_COMPONENTS.includes(c)) throw new Error(`dependency: unknown node "${name}"`);
  if (sim && !SIMULATED_COMPONENTS.includes(c)) throw new Error(`dependency: ${c} has no simulation node (simulated: ${SIMULATED_COMPONENTS.join(', ')})`);
  return { name, component: c, simulation: sim };
}

/**
 * Checks a graph: known nodes, no self edges, and an acyclic ordering subgraph (render-input, simulation-input,
 * collider). Returns a topological order of the ordering subgraph; throws with the cycle on a cycle.
 */
export function validateGraph(graph: readonly DependencyEdge[]): string[] {
  const nodes = new Set<string>();
  for (const ed of graph) {
    parseNode(ed.from);
    parseNode(ed.to);
    if (ed.from === ed.to) throw new Error(`dependency: self edge on ${ed.from} (${ed.kind})`);
    nodes.add(ed.from);
    nodes.add(ed.to);
  }
  const out = new Map<string, string[]>();
  for (const ed of graph) if (ORDERING_KINDS.includes(ed.kind)) out.set(ed.from, [...(out.get(ed.from) ?? []), ed.to]);
  const state = new Map<string, 0 | 1 | 2>();
  const order: string[] = [];
  const stack: string[] = [];
  const visit = (n: string): void => {
    const s = state.get(n) ?? 0;
    if (s === 2) return;
    if (s === 1) {
      const cycle = [...stack.slice(stack.indexOf(n)), n];
      throw new Error(`dependency: cycle in the evaluation order: ${cycle.join(' → ')}`);
    }
    state.set(n, 1);
    stack.push(n);
    for (const m of [...(out.get(n) ?? [])].sort()) visit(m);
    stack.pop();
    state.set(n, 2);
    order.push(n);
  };
  for (const n of [...nodes].sort()) visit(n);
  return order.reverse();
}

type Need = 'render' | 'simulate' | 'proxy' | 'collider';

export interface PlanOptions {
  /** components that have a simulation (default SIMULATED_COMPONENTS) */
  simulated?: readonly DetailComponent[];
  /** render level of a visible component from its screen size (default lod.ts levelForPx, no hysteresis) */
  lodLevel?: (component: DetailComponent, screenPx: number) => LodLevel;
  /** components whose simulation the caller needs (state carried into a later reveal: shot.ts) */
  simulate?: readonly DetailComponent[];
  /** hidden components to keep loaded (visible later in the shot: shot.ts) */
  retain?: readonly DetailComponent[];
}

const VISIBLE = new Set(['visible', 'partial', 'through-transparent']);

/** One ComponentPlan per component of `visibilities` (in DETAIL_COMPONENTS order). */
export function planDetail(visibilities: readonly ComponentVisibility[], graph: readonly DependencyEdge[] = DEFAULT_DEPENDENCIES, opts: PlanOptions = {}): ComponentPlan[] {
  validateGraph(graph);
  const simulated = opts.simulated ?? SIMULATED_COMPONENTS;
  const lodLevel = opts.lodLevel ?? ((c: DetailComponent, px: number) => levelForPx(c, px));
  const vis = new Map(visibilities.map((v) => [v.component, v]));
  const needs = new Map<string, Map<Need, string[]>>();
  const add = (node: string, need: Need, why: string): boolean => {
    let m = needs.get(node);
    if (!m) needs.set(node, (m = new Map()));
    const list = m.get(need);
    if (list) {
      if (!list.includes(why)) list.push(why);
      return false;
    }
    m.set(need, [why]);
    return true;
  };
  const has = (node: string, need: Need) => needs.get(node)?.has(need) ?? false;
  const present = (node: string) => vis.has(parseNode(node).component);
  const visible = (c: DetailComponent) => VISIBLE.has(vis.get(c)?.state ?? 'off-screen');

  // seeds
  for (const v of visibilities) {
    const c = v.component;
    const isSim = simulated.includes(c);
    if (visible(c)) {
      add(c, 'render', `${v.state}`);
      if (isSim) add(simNode(c), 'simulate', `${c} is drawn`);
    } else {
      if (v.relevance.shadow) add(c, 'proxy', 'casts a shadow on a visible component');
      if (v.relevance.reflection) add(c, 'proxy', 'seen in a reflection');
      if (isSim && (v.relevance.simulation || opts.simulate?.includes(c))) add(simNode(c), 'simulate', opts.simulate?.includes(c) ? 'state carried into a later reveal' : 'relevant to a simulation');
    }
  }
  // propagate to a fixpoint (needs only grow)
  let changed = true;
  while (changed) {
    changed = false;
    for (const ed of graph) {
      if (!present(ed.from) || !present(ed.to)) continue;
      const to = parseNode(ed.to);
      const from = parseNode(ed.from);
      const toActive = to.simulation ? has(ed.to, 'simulate') : has(ed.to, 'render');
      if (!toActive) continue;
      const fromDrawn = !from.simulation && visible(from.component);
      // sealed parts (inside an opaque worn item, behind the closed lips) cast no shadow and occlude nothing of their
      // own: the cover does it in their place
      const fromSealed = !from.simulation && (vis.get(from.component)?.state === 'contained' || vis.get(from.component)?.enclosed === true);
      switch (ed.kind) {
        case 'render-input':
        case 'simulation-input':
          if (from.simulation) changed = add(ed.from, 'simulate', `input of ${ed.to}`) || changed;
          else if (!fromDrawn) changed = add(ed.from, ed.kind === 'render-input' ? 'proxy' : 'collider', `input of ${ed.to}`) || changed;
          break;
        case 'collider':
          if (!from.simulation) changed = add(ed.from, 'collider', `collider of ${ed.to}`) || changed;
          break;
        case 'shadow':
          if (!fromDrawn && !fromSealed) changed = add(ed.from, 'proxy', `shadow onto ${ed.to}`) || changed;
          break;
        case 'occludes':
          if (!fromDrawn && !fromSealed) changed = add(ed.from, 'proxy', `occludes ${ed.to}`) || changed;
          break;
      }
    }
  }

  const out: ComponentPlan[] = [];
  for (const c of DETAIL_COMPONENTS) {
    const v = vis.get(c);
    if (!v) continue;
    const n = needs.get(c) ?? new Map<Need, string[]>();
    const simulate = simulated.includes(c) && has(simNode(c), 'simulate');
    const collision = n.has('collider');
    const reasons = [`${v.state}${v.state === 'through-transparent' ? ` (transmission ${v.transmission.toFixed(2)})` : ''}`];
    for (const [need, why] of n) if (need !== 'render') reasons.push(`${need}: ${why.join('; ')}`);
    if (simulate) reasons.push(`simulate: ${(needs.get(simNode(c))?.get('simulate') ?? []).join('; ')}`);
    let cls: DetailClass;
    let render: LodLevel = 'off';
    let retain = false;
    if (visible(c)) {
      cls = 'render-visible';
      render = lodLevel(c, v.screenPx);
      retain = true;
    } else if (simulate) {
      cls = 'hidden-simulation-relevant';
      retain = true;
    } else if (n.has('proxy')) {
      cls = 'low-detail-proxy';
      // drawn into the shadow, reflection or depth pass; an input-only proxy is not drawn
      render = (n.get('proxy') ?? []).some((w) => !w.startsWith('input of')) ? 'L3' : 'off';
    } else if (v.relevance.future || opts.retain?.includes(c)) {
      cls = 'retained-source';
      retain = true;
      reasons.push(v.relevance.future ? 'visible within the prewarm window' : 'visible later in the shot');
    } else if (collision) cls = 'collision';
    else cls = 'hidden-unnecessary';
    if (!retain && (v.relevance.future || opts.retain?.includes(c))) retain = true;
    out.push({ component: c, class: cls, render, simulate, collision, retain, blend: 1, prewarm: !visible(c) && v.relevance.future, reasons });
  }
  return out;
}
