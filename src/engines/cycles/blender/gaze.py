"""
How far the head turns towards a target: the rule of src/engines/character/gaze.ts, which says why, in degrees.
Pure Python (no Blender): tests/gaze.test.ts compares the two.
"""
import math

BESIDE, STRAIGHT, TURN_FROM, TURN_TO, NEAR = 90.0, 1.0, 170.0, 90.0, 0.3
AWAY, REACH = 150.0, 70.0


def wrap(deg):
    """The angle in [-180, 180)."""
    return deg - 360.0 * math.floor((deg + 180.0) / 360.0)


def smoothstep(lo, hi, x):
    u = max(0.0, min(1.0, (x - lo) / (hi - lo)))
    return u * u * (3 - 2 * u)


def side(yaws):
    """The shoulder (1 left, -1 right) over which an action looks behind: `yaws` are the target's directions over its
    time, evenly spaced."""
    yaws = list(yaws)
    first = next((y for y in map(wrap, yaws) if BESIDE < abs(y) < 180.0 - STRAIGHT), None)
    if first is None:
        return 1
    first = 1 if first > 0 else -1
    here, there = ([abs(wrap(y - turn(y, over, REACH))) for y in yaws] for over in (first, -first))
    return -first if max(here) > AWAY >= max(there) and sum(there) < sum(here) else first


def turn(yaw, over, limit, distance=math.inf):
    """The turn of a head that reaches `limit` to either side, towards a target at `yaw` and `distance` m away on the
    floor. over: the shoulder it looks behind over."""
    y = wrap(yaw) * over
    if y < -TURN_TO:
        y = limit * (1 - 2 * smoothstep(-TURN_FROM, -TURN_TO, y))
    else:
        y = max(-limit, min(limit, y))
    return over * y * smoothstep(0.0, NEAR, distance)
