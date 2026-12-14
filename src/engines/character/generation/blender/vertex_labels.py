"""
Per-vertex labels from vertex-group weights: one implementation for the appearance stage (appearance_gen.py, the mouth
pocket's lip test) and the character-detail head export (src/engines/character-detail/blender/head_export.py, the skin
subset; character-detail depends on the character engine, not the reverse). Imports nothing and changes no Blender
state, so a script of either engine can put this folder on sys.path and import it.
"""


def dominant_labels(obj):
    """Per vertex: the name of the vertex group of largest weight, '' for a vertex in no group or of weight 0 in every
    group it is in (a membership of weight 0 moves nothing, so it labels nothing). On a tie the group listed first on
    the vertex wins; a group index with no vertex group of that index is skipped."""
    names = {g.index: g.name for g in obj.vertex_groups}
    out = []
    for v in obj.data.vertices:
        best, w = '', 0.0
        for g in v.groups:
            if g.weight > w and g.group in names:
                best, w = names[g.group], g.weight
        out.append(best)
    return out
