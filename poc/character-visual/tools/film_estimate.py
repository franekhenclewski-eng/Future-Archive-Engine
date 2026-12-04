#!/usr/bin/env python3
"""
Render-time estimates for the real projects: frames come from projects/<id>/project.json (format.fps, default 30,
and the duration of every shot, split into shots with and without characters). The per-frame costs are passed in
as measured numbers, in seconds per full-resolution frame on this machine.

  film_estimate.py --cost cycles128=1180 --cost eevee_high=210 [--speedup gpu4090=60] [--rest threejs=3.0]

Prints a Markdown table. Hybrid = character shots with the given engine, the other shots with the Three.js
pipeline (`--rest`).
"""
import argparse
import glob
import json
import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))


def projects():
    out = []
    for p in sorted(glob.glob(os.path.join(ROOT, 'projects', '*', 'project.json'))):
        d = json.load(open(p))
        fps = (d.get('format') or {}).get('fps', 30)
        shots = d.get('shots', [])
        char = sum(s['duration'] for s in shots if s.get('characters'))
        total = sum(s['duration'] for s in shots)
        out.append((os.path.basename(os.path.dirname(p)), fps, total, char))
    return out


def hours(sec):
    return f'{sec / 3600:.1f} h' if sec >= 3600 else f'{sec / 60:.0f} min'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--cost', action='append', default=[], help='name=seconds per full-res frame')
    ap.add_argument('--rest', default='threejs=3.0', help='name=seconds per frame for shots without characters')
    ap.add_argument('--char-seconds', action='append', default=[], help='id=seconds override of the character-shot duration')
    a = ap.parse_args()
    costs = [(k, float(v)) for k, v in (c.split('=') for c in a.cost)]
    rest_name, rest_cost = a.rest.split('=')
    rest_cost = float(rest_cost)
    override = dict((k, float(v)) for k, v in (c.split('=') for c in a.char_seconds))
    print('| Film | fps | Length | Character shots | Frames (all / character) | ' + ' | '.join(
        f'{k}: whole film / hybrid' for k, _ in costs) + ' |')
    print('|---|---|---|---|---|' + '---|' * len(costs))
    for pid, fps, total, char in projects():
        char = override.get(pid, char)
        n, nc = round(total * fps), round(char * fps)
        cells = []
        for _, c in costs:
            cells.append(f'{hours(n * c)} / {hours(nc * c + (n - nc) * rest_cost)}')
        print(f'| {pid} | {fps} | {total:.1f} s | {char:.1f} s | {n} / {nc} | ' + ' | '.join(cells) + ' |')
    print(f'\nHybrid = character frames with the named engine + other frames with {rest_name} at {rest_cost:g} s/frame.')


if __name__ == '__main__':
    main()
