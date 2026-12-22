"""
The feet as Blender draws them: what the foot-contact metrics (src/engines/character/contact-metrics.ts) measure, read at
the current frame of a keyed rig (render_contract.bake_foot_contact). Per foot:

  heel, ball, tip   reference points fixed to the bones: the measured heel pivot on the foot bone, ball and tip on the
                    toe bone (legs.MTP_TOE)
  joints, ankle     hip, knee, ankle and MTP joint
  regionMin         the lowest evaluated vertex of the heel, ball and toe regions; meshMin: of the whole foot
  sole, edges       a few vertices of the drawn tread, the same ones in every frame, so the metrics see the picture of the
                    boot and not only the skeleton under it

A region that draws nothing is null and its group empty: nothing stands in for it, and the metrics report the foot as not
measured. This is the sampling of the Three.js runtime (src/engines/render/runtime/feet.ts). It is a module of its own, not
part of legs.py, because it measures the picture and does not shape it: the identity assets, whose version follows
legs.py (IDENTITY_SOURCES), stay valid when it changes.
"""
import math

import bpy
import numpy as np

import legs
from legs import SIDES

# the constants of chooseVertices (feet.ts): height above the plane an undeformed foot rests on up to which a vertex of a
# segment belongs to its tread (m); the steepest resting plane looked for; share of a segment's weight from which a vertex
# moves with that segment alone
TREAD = 1e-3
SLOPE = 0.35
RIGID = 0.98


def _above_resting_plane(P, x, z):
    """Height of every vertex above the plane the undeformed foot rests on with its weight at (x, z): of the planes below
    all vertices the one that is highest there (feet.ts restingPlane)."""
    dx, dz = P[:, 0] - x, P[:, 2] - z
    under = lambda a, b: float((P[:, 1] - a * dx - b * dz).min())  # noqa: E731

    def best(f):
        lo, hi = -SLOPE, SLOPE
        for _ in range(28):
            third = (hi - lo) / 3
            if f(lo + third) < f(hi - third):
                lo += third
            else:
                hi -= third
        return (lo + hi) / 2

    along = lambda a: best(lambda b: under(a, b))  # noqa: E731
    a = best(lambda s: under(s, along(s)))
    b = along(a)
    return P[:, 1] - a * dx - b * dz - under(a, b)


def sole_vertices(P, WF, WT, side, heel_pivot, mtp):
    """The drawn sole vertices of one foot whose paths the metrics follow (SolePoints in contact-metrics.ts), as indices by
    group: the corners of the tread of the foot segment and of the toe segment, and the two tread vertices nearest to the
    heel-strike pivot. The rule is that of chooseVertices in feet.ts: keep the two in step. Every group is ordered medial,
    lateral, the rear pair before the front pair, and is there as a whole or not at all.
    P: undeformed positions (sole frame: x to the character's left, y up, z forward); WF, WT: foot and toe weights;
    heel_pivot, mtp: (z, y) of the measured foot."""
    rest = np.nonzero(WF + WT >= legs.FOOT_WEIGHT)[0]
    if not len(rest):
        return {'heel': [], 'foot': [], 'toe': []}
    above = np.full(len(P), math.inf)
    above[rest] = _above_resting_plane(P[rest], (P[rest, 0].min() + P[rest, 0].max()) / 2, (heel_pivot[0] + mtp[0]) / 2)
    rigid = np.maximum(WF, WT) >= RIGID
    medial = -1 if side == 'L' else 1  # x points to the character's left: the left foot's medial side is -x

    def corners(own, ends, pivot=None):
        if not len(own):
            return []
        x0, x1 = P[own, 0].min(), P[own, 0].max()
        tread = own[above[own] <= above[own].min() + TREAD]
        z0, z1 = P[tread, 2].min(), P[tread, 2].max()
        out = []
        for end in ends:
            for sign in (medial, -medial):
                aside = (P[tread, 0] - (x0 + x1) / 2) * sign
                half, aside = tread[aside > 0], aside[aside > 0]
                if not len(half):
                    continue
                if pivot is not None:
                    cost = np.hypot(P[half, 2] - pivot[0], P[half, 1] - pivot[1])
                else:  # far out and far along, each in shares of the segment's size
                    along = P[half, 2] - z0 if end == 'front' else z1 - P[half, 2]
                    cost = -aside / (x1 - x0) - (along / ((z1 - z0) or 1)) * 0.5
                out.append(int(half[int(np.argmin(cost))]))
        return out if len(out) == 2 * len(ends) else []

    toe = WT > WF
    foot, toes = rest[~toe[rest] & rigid[rest]], rest[toe[rest] & rigid[rest]]
    return {'heel': corners(foot, ('rear',), heel_pivot), 'foot': corners(foot, ('rear', 'front')), 'toe': corners(toes, ('rear', 'front'))}


class ContactProbe:
    """Reads one character's feet at the current (evaluated) frame: the samples of contact-metrics.ts, world y-up."""

    def __init__(self, rig, measured, rest):
        self.rig = rig
        self.rest = rest
        f = measured['foot']
        self.points = {}
        split = (f['heelPivot'][0] + f['mtp'][0]) / 2
        for s in SIDES:
            self.points[s] = {
                'heel': rest.to_arm(s, f['heelPivot'][0], f['heelPivot'][1]),
                'ball': rest.to_arm(s, f['ball'][0], f['ball'][1]),
                'tip': rest.to_arm(s, f['tip'][0], f['tip'][1]),
            }
        # the foot regions of every evaluated vertex, from the rest pose
        keep = rig.data.pose_position
        rig.data.pose_position = 'REST'
        bpy.context.view_layer.update()
        dg = bpy.context.evaluated_depsgraph_get()
        self.meshes = {s: [] for s in SIDES}
        # per side: group -> [(index into self.meshes, vertex)]
        self.sole = {}
        try:
            for s, items in legs.foot_meshes(rig).items():
                o0 = rest.side[s]['origin']
                rest_pts, wfs, wts, where = [], [], [], []
                for o, wf, wt in items:
                    P = legs._arm_coords(rig, o, dg)
                    rest_pts.append((P - np.array(o0)) @ np.array(legs.S0))
                    wfs.append(wf)
                    wts.append(wt)
                    where += [(len(self.meshes[s]), i) for i in range(len(P))]
                    z = -(P[:, 1] - o0.y)  # forward
                    on = (wf + wt) >= legs.MESH_WEIGHT
                    main = (wf + wt) >= legs.FOOT_WEIGHT
                    toe = main & (wt > wf)
                    heel = main & ~toe & (z < split)
                    ball = main & ~toe & (z >= split)
                    self.meshes[s].append((o, np.nonzero(on)[0], {'heel': np.nonzero(heel)[0], 'ball': np.nonzero(ball)[0], 'toe': np.nonzero(toe)[0]}))
                groups = sole_vertices(np.concatenate(rest_pts), np.concatenate(wfs), np.concatenate(wts), s, f['heelPivot'], f['mtp']) if items else {}
                self.sole[s] = {k: [where[i] for i in groups.get(k, [])] for k in ('heel', 'foot', 'toe')}
        finally:
            rig.data.pose_position = keep
            bpy.context.view_layer.update()

    def sample(self, dg):
        """Per side: reference points, ankle, joints, lowest vertex per region and overall, the sole vertices and the two
        edges of the sole at the ball line (world y-up lists; None: nothing is drawn there)."""
        rig = self.rig
        ev = rig.evaluated_get(dg)
        mw = rig.matrix_world.copy()
        pb = ev.pose.bones
        out = {}
        for s in SIDES:
            foot = pb[f'foot.{s}']
            toe = pb[f'{legs.MTP_TOE}.{s}']
            r = self.rest.side[s]
            fm = mw @ foot.matrix @ r['foot'].inverted()
            tm = mw @ toe.matrix @ rig.data.bones[f'{legs.MTP_TOE}.{s}'].matrix_local.inverted()
            pts = self.points[s]
            low = {'heel': None, 'ball': None, 'toe': None}
            mesh_min = None
            drawn = []
            for o, on, regions in self.meshes[s]:
                me = o.evaluated_get(dg).data
                W = legs._coords(me)
                m = np.array(o.matrix_world)
                W = W @ m[:3, :3].T + m[:3, 3]
                drawn.append(W)
                if len(on):
                    k = on[int(np.argmin(W[on, 2]))]
                    if mesh_min is None or W[k, 2] < mesh_min[2]:
                        mesh_min = W[k].copy()
                for name, ix in regions.items():
                    if len(ix):
                        k = ix[int(np.argmin(W[ix, 2]))]
                        if low[name] is None or W[k, 2] < low[name][2]:
                            low[name] = W[k].copy()
            yu = lambda v: [round(float(v[0]), 6), round(float(v[2]), 6), round(float(-v[1]), 6)]  # noqa: E731
            sole = {k: [yu(drawn[m][i]) for m, i in ix] for k, ix in self.sole[s].items()}
            out[s] = {
                'heel': yu(fm @ pts['heel']),
                'ball': yu(tm @ pts['ball']),
                'tip': yu(tm @ pts['tip']),
                'ankle': yu(mw @ foot.head),
                'regionMin': {k: yu(v) if v is not None else None for k, v in low.items()},
                'meshMin': yu(mesh_min) if mesh_min is not None else None,
                'sole': sole,
                'edges': {'medial': sole['toe'][0], 'lateral': sole['toe'][1]} if sole['toe'] else None,
                'joints': {
                    'hip': yu(mw @ pb[f'upperleg01.{s}'].head),
                    'knee': yu(mw @ pb[f'lowerleg01.{s}'].head),
                    'ankle': yu(mw @ foot.head),
                    'toe': yu(mw @ toe.head),
                },
            }
        return out
