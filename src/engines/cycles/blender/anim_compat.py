"""
F-curves of an action on every Blender the adapter accepts (config/render.json cycles.minVersion 4.2 up to the
production role 5.0.1, config/blender.json).

Blender 4.4 made actions slotted: the F-curves live in layers -> strips -> the channelbag of a slot, and
`Action.fcurves` stayed only as a legacy proxy. Blender 5.0 removed that proxy, so `action.fcurves` raises
AttributeError there (it broke every walking character and the parity `neutral` pass on 5.0.1).
"""


def action_fcurves(action, slot=None):
    """The F-curves `action` holds for `slot` (an ActionSlot; None: every slot), as a list. A legacy action (Blender
    before 4.4) has its F-curves on the action itself; an empty action, or None, has none."""
    if action is None:
        return []
    layered = getattr(action, 'is_action_layered', None)
    if layered is None:  # no flag: an old Blender (Action.fcurves only) or a newer one that dropped it
        layered = not hasattr(action, 'fcurves')
    if not layered:
        return list(action.fcurves)  # legacy (empty or not); never a silent [] for a keyed action
    slots = list(action.slots) if slot is None else [slot]
    out = []
    for layer in action.layers:
        for strip in layer.strips:
            for s in slots:
                bag = strip.channelbag(s)
                if bag is not None:
                    out.extend(bag.fcurves)
    return out


def animation_fcurves(id_data):
    """The F-curves that animate `id_data` (an object, a scene, ...): its assigned action's, for its assigned slot."""
    ad = id_data.animation_data
    if ad is None or ad.action is None:
        return []
    return action_fcurves(ad.action, getattr(ad, 'action_slot', None))
