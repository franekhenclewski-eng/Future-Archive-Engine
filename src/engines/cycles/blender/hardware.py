"""
Which devices can Cycles render on here? Prints one line: FAE_HARDWARE {json}.

  blender -b --factory-startup --python hardware.py

Used by `fae hardware` and the Cycles backend's device choice (src/engines/cycles/blender.ts). Read-only: it changes
no preferences on disk (factory startup, nothing saved).
"""
import json
import os

import bpy

BACKENDS = ('OPTIX', 'CUDA', 'HIP', 'METAL', 'ONEAPI')


def cpu_model():
    try:
        with open('/proc/cpuinfo') as f:
            for line in f:
                if line.startswith('model name'):
                    return line.split(':', 1)[1].strip()
    except OSError:
        pass
    import platform
    return platform.processor() or platform.machine()


def gpus():
    prefs = bpy.context.preferences.addons['cycles'].preferences
    out = []
    for backend in BACKENDS:
        try:
            prefs.compute_device_type = backend
        except TypeError:
            continue  # backend not compiled into this build / platform
        try:
            prefs.refresh_devices()
            devices = prefs.get_devices_for_type(backend)
        except Exception:  # noqa: BLE001 - a broken driver must not break the probe
            continue
        out += [{'backend': backend, 'name': d.name} for d in devices if d.type != 'CPU']
    return out


def report():
    return {'blender': bpy.app.version_string, 'cpu': {'threads': os.cpu_count() or 1, 'model': cpu_model()}, 'gpus': gpus()}


def apply_device(device):
    """Configure the scene for `device` ("cpu" or "gpu:<BACKEND>"). Returns the device actually used."""
    sc = bpy.context.scene
    if not device.startswith('gpu:'):
        sc.cycles.device = 'CPU'
        return 'cpu'
    backend = device.split(':', 1)[1]
    prefs = bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type = backend
    prefs.refresh_devices()
    found = [d for d in prefs.get_devices_for_type(backend) if d.type != 'CPU']
    if not found:
        raise RuntimeError(f'GPU backend {backend} has no device on this machine')
    for d in prefs.get_devices_for_type(backend):
        d.use = d.type != 'CPU'
    sc.cycles.device = 'GPU'
    return device


if __name__ == '__main__':
    print('FAE_HARDWARE ' + json.dumps(report()), flush=True)
