"""
Secondary motion of costume parts (Cycles backend): small, deterministic, physically driven.

A part that hangs from the costume (belt pouches) swings about a hinge at its top edge as a damped spring-pendulum
driven by the acceleration of the hinge itself, measured from the already-keyed animation (walk, idle, seated
lean). Nothing is random and nothing depends on wall-clock time: the same animation gives the same swing, frame for
frame, on every render. The swing is kept subtle (a few degrees, clamped) and only adds to the bone it hangs from,
so the part never leaves the costume.

Only the Cycles render path uses this; the shared identity asset (GLB) is not changed by it, and Three.js draws
these parts rigid (see docs/character-visual/09-shared-identity-models.md §9.9).
"""
import math

import bpy
from mathutils import Matrix, Vector

FREQ_HZ = 4.0  # natural frequency of a stiff, strapped belt pouch
DAMPING = 0.4  # damping ratio
ARM = 0.045  # hinge to the part's centre of mass (m)
MAX_DEG = 5.0  # never more than this from the rest attitude
SUBSTEPS = 8


def hinge_parts(rig, prefix='Pouch'):
    """Put each hanging part of `rig` (bone-parented, name containing `prefix`) under an empty at its top edge."""
    bpy.context.view_layer.update()
    hinges = []
    for ob in [o for o in bpy.data.objects if o.parent == rig and o.parent_type == 'BONE' and prefix in o.name]:
        mw = ob.matrix_world.copy()
        top = mw @ Vector((0, 0, max(v.co.z for v in ob.data.vertices)))
        e = bpy.data.objects.new(f'{ob.name}Hinge', None)
        bpy.context.scene.collection.objects.link(e)
        e.empty_display_size = 0.02
        e.matrix_world = Matrix.Translation(top) @ rig.matrix_world.to_3x3().normalized().to_4x4()
        e.parent = rig
        e.parent_type = 'BONE'
        e.parent_bone = ob.parent_bone
        bpy.context.view_layer.update()
        e.matrix_world = Matrix.Translation(top) @ rig.matrix_world.to_3x3().normalized().to_4x4()
        bpy.context.view_layer.update()
        ob.parent = e
        ob.parent_type = 'OBJECT'
        ob.matrix_parent_inverse = Matrix.Identity(4)
        bpy.context.view_layer.update()
        ob.matrix_world = mw
        hinges.append(e)
    return hinges


def swing(hinges, n_frames, fps):
    """Key the hinges' swing for frames 1..n_frames from their own measured acceleration. Returns the peak angle
    (degrees) per hinge."""
    sc = bpy.context.scene
    if not hinges:
        return {}
    pos = {e.name: [] for e in hinges}
    rot = {e.name: [] for e in hinges}
    for f in range(1, n_frames + 1):
        sc.frame_set(f)
        for e in hinges:
            pos[e.name].append(e.matrix_world.translation.copy())
            rot[e.name].append(e.matrix_world.to_3x3().normalized())
    dt = 1.0 / fps
    w = 2 * math.pi * FREQ_HZ
    lim = math.radians(MAX_DEG)
    peaks = {}
    for e in hinges:
        P, R = pos[e.name], rot[e.name]
        phi = psi = dphi = dpsi = 0.0
        peak = 0.0
        for i in range(n_frames):
            if 0 < i < n_frames - 1:
                a = (P[i + 1] - 2 * P[i] + P[i - 1]) / (dt * dt)
            else:
                a = Vector((0, 0, 0))
            al = R[i].transposed() @ a  # in the hinge's own frame (x lateral, y back, z up)
            h = dt / SUBSTEPS
            for _ in range(SUBSTEPS):
                dphi += h * (-w * w * phi - 2 * DAMPING * w * dphi - al.y / ARM)
                dpsi += h * (-w * w * psi - 2 * DAMPING * w * dpsi + al.x / ARM)
                phi = max(-lim, min(lim, phi + h * dphi))
                psi = max(-lim, min(lim, psi + h * dpsi))
            e.delta_rotation_euler = (phi, psi, 0.0)  # on top of the hinge's own attitude (local axes)
            e.keyframe_insert('delta_rotation_euler', frame=i + 1)
            peak = max(peak, abs(phi), abs(psi))
        peaks[e.name] = round(math.degrees(peak), 2)
    return peaks
