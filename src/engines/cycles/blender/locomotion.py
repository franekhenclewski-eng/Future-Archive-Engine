"""
The upper body of a walking character (scene contract 2.0.0).

Since contract 2.0.0 the Cycles adapter plans no walk of its own: the shared locomotion plan
(src/engines/character/gait) decides the root, heading, pelvis and every footstep, and legs.py puts the pelvis, legs,
feet and toes exactly there. What stays here is the upper body the plan does not draw, driven by the plan's numbers:

  cycle phase  arms swing in opposition to the legs (1 cycle = 2 steps, a left heel strike at an integer phase)
  speed        swing amplitude and elbow flex (WALK_UPPER) and the forward lean grow with the speed
  acceleration lean into speeding up, back when slowing down
  turn         lean into the turn ahead; the head leads it
  pelvis       the plan's pelvis yaw and list are carried by the armature object (legs.place); the trunk takes both back,
               and the chest turns with the arms (shoulders opposite to the hips)
  pace         0 a walk, 1 a run: the arms, elbows, lean and hands go over to those of a run (RUN_UPPER)
  prop arm     one hand can carry a prop: the reading grip keeps its solved posture, the carrying arm swings little

The PoC's own walk planner (iteration 2: Path, plan, foot_at, animate) is in poc/character-visual/blender/locomotion_v1.py.
"""
import math

import pose

# The arms of a walk (degrees), the numbers of the Three.js rig (character/runtime/clips.ts WALK_UPPER: what each is)
WALK_UPPER = {'speed': 1.25, 'arm': 17, 'still': 16, 'elbow': [28, 44], 'chest': 11.5}
# The upper body of a run (degrees), the numbers of the Three.js rig (character/runtime/clips.ts RUN_UPPER: what each is)
RUN_UPPER = {'lean': 8, 'arm': 30, 'elbow': [70, 95], 'inward': 12, 'chest': 12.8}


def walk_upper(rig, t, phase, speed, accel=0.0, turn=0.0, pelvis_yaw=0.0, pelvis_list=0.0, prop_arm=None, prop_grip=None, prop_pose=None,
               gaze=(0.0, 0.0, 0.0), pace=0.0):
    """Pose the upper body of a walking character at time t (s). phase: the plan's cycle phase; speed: m/s; pace: the
    plan's share of a run (0..1); accel: m/s^2; turn: heading change ahead (rad, > 0 = to the left); pelvis_yaw /
    pelvis_list: the plan's (rad); gaze: what the head looks at, (yaw, pitch, weight) with both angles times the weight,
    in degrees in the rig's frame (render_contract.intent). Resets the pose first (constraints included); the legs are
    posed afterwards by legs.solve_leg."""
    pose.reset(rig)
    vn = max(0.0, min(1.5, speed / WALK_UPPER['speed']))
    gp = 2.0 * phase  # steps: a left heel strike at even values, a right one at odd values
    yaw = math.degrees(pelvis_yaw)
    lst = math.degrees(pelvis_list)
    walk = 1.0 - pace
    lean_fwd = walk * 2.5 * vn + pace * RUN_UPPER['lean'] + 3.0 * max(-1.0, min(1.0, accel / 1.2))
    lean_turn = -math.degrees(turn) * 0.12 * vn
    # one period at every speed: another one below some speed threw the head 12 mm into the frame that crossed it (the breath of
    # a body at rest is the idle's, which render_contract blends in as the walk slows down)
    breath = math.sin(2 * math.pi * t / 2.6)
    # the chest: back to the travel direction over the pelvis yaw, then its own turn with the arms (the right shoulder in
    # front at a left heel strike); upright over the pelvis list (the object rolls by -list about Y)
    chest = (walk * WALK_UPPER['chest'] * min(1.0, vn) + pace * RUN_UPPER['chest']) * math.cos(math.pi * gp)
    pose.rot(rig, 'spine04', (0, 0, 1), -yaw)
    pose.rot(rig, 'spine02', (0, 0, 1), chest)
    pose.rot(rig, 'spine04', (0, 1, 0), lst)
    pose.rot(rig, 'spine04', (1, 0, 0), lean_fwd * 0.6)
    pose.rot(rig, 'spine03', (0, 1, 0), lean_turn)
    pose.rot(rig, 'spine02', (1, 0, 0), lean_fwd * 0.4 - 0.7 * breath)
    pose.rot(rig, 'clavicle.L', (0, 1, 0), 0.5 * breath)
    pose.rot(rig, 'clavicle.R', (0, 1, 0), -0.5 * breath)
    # head: leads the turn and keeps facing the travel direction against the turn of the chest; a target takes it over by
    # the weight of its action, in world space: the rig's frame carries the pelvis yaw, the trunk its counterpart
    gaze_yaw, gaze_pitch, held = gaze
    free = 1.0 - held
    look_yaw = math.degrees(turn) * 0.45 * free - chest
    pose.rot(rig, 'neck01', (0, 0, 1), look_yaw * 0.5)
    pose.rot(rig, 'head', (0, 0, 1), look_yaw * 0.5)
    pose.rot(rig, 'neck01', (1, 0, 0), (-2.5 - lean_fwd * 0.5) * free - lean_fwd * held)
    if held > 0:
        pose.look(rig, gaze_yaw + held * yaw, gaze_pitch)
    # arms: the left arm forward at a right heel strike, back at a left one
    amp = WALK_UPPER['arm'] * (0.25 + 0.75 * vn)
    for f in 'LR':
        sw = amp * math.cos(math.pi * gp + (math.pi if f == 'L' else 0.0))
        # (a run swings the arms about the line of the leaning trunk; in the walk they hang from the vertical)
        front = math.cos(math.pi * gp) * (-1.0 if f == 'L' else 1.0)
        run_sw = RUN_UPPER['arm'] * front - RUN_UPPER['lean']
        if prop_arm == f and prop_pose:
            # reading grip: the arm keeps its solved posture (interaction.ts "read": no swing)
            pose.apply_grip(rig, prop_pose)
            if prop_grip:
                pose.apply_grip(rig, prop_grip)
        elif prop_arm == f:
            # carried at the side: arm nearly straight, the prop hanging upright beside the thigh, held by its top edge;
            # the carrying arm swings far less than the free one
            sw = 0.3 * (walk * sw + pace * run_sw)
            pose.arms_down(rig, f, out=0.15, back=0.0, flex=14 + 2 * breath)
            pose.rot(rig, f'upperarm01.{f}', (1, 0, 0), -3 - sw)
            if prop_grip:
                pose.apply_grip(rig, prop_grip)
            else:
                pose.relax_hand(rig, f, curl=0.3, thumb=0.2)
        else:
            def bent(low, high):
                return (low + high) / 2 + (high - low) / 2 * front
            still = WALK_UPPER['still']
            bend = walk * (still + vn * (bent(*WALK_UPPER['elbow']) - still)) + pace * bent(*RUN_UPPER['elbow'])
            sw = walk * sw + pace * run_sw
            pose.arms_down(rig, f, out=0.1, back=0.02 * walk, flex=bend)
            pose.rot(rig, f'upperarm01.{f}', (1, 0, 0), -sw)
            if pace > 0:
                pose.rot(rig, f'upperarm01.{f}', (0, 0, 1), (-1.0 if f == 'L' else 1.0) * pace * RUN_UPPER['inward'])
            pose.relax_hand(rig, f, curl=0.75 + 0.1 * vn)
