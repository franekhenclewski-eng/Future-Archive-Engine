"""
Read-only measurement of generated bodies for the `build` calibration (decision D6,
docs/character-system/BUILD_CALIBRATION.md): body volume from the closed skin mesh in the bind pose, mass at an assumed
density, BMI, and waist-to-height from the generator's own measurement record.

    blender -b --python body_volume.py -- out.json <body-dir> [<body-dir> ...]

Each <body-dir> is a generator output (body.blend, report.json). Nothing is written next to the bodies. The density is
an assumption (whole-body average, 1010 kg/m^3, between lean and adipose tissue), as in VISUAL_REVIEW_PART4.md; the
calibration uses BMI ratios between builds, which the density cancels out of.
"""
import json
import os
import sys

import bmesh
import bpy

DENSITY = 1010.0


def measure(body_dir):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    with bpy.data.libraries.load(os.path.join(body_dir, 'body.blend')) as (src, dst):
        dst.objects = src.objects
    body = next(o for o in dst.objects if o is not None and o.type == 'MESH')
    bm = bmesh.new()
    bm.from_mesh(body.data)  # bind pose: the data, no modifiers
    bm.transform(body.matrix_world)
    holes = sum(1 for e in bm.edges if len(e.link_faces) == 1)
    vol = abs(bm.calc_volume(signed=True))
    bm.free()
    rep = json.load(open(os.path.join(body_dir, 'report.json')))
    req = rep['request']
    meas = rep['result']['measurements']
    h = float(req['height'])
    mass = vol * DENSITY
    waist = meas['girths']['waist']['circumference']
    return {
        'id': rep['id'],
        'build': req['macro']['weight'],
        'height': h,
        'volumeM3': round(vol, 5),
        'boundaryEdges': holes,
        'massKg': round(mass, 1),
        'bmi': round(mass / h ** 2, 2),
        'waistM': round(float(waist), 4) if waist else None,
        'waistToHeight': round(float(waist) / h, 3) if waist else None,
    }


argv = sys.argv[sys.argv.index('--') + 1:]
out = [measure(d) for d in argv[1:]]
json.dump(out, open(argv[0], 'w'), indent=1)
for r in out:
    print('FAE_VOLUME', json.dumps(r), flush=True)
