"""
Build a cinematic character from its identity record (identities.json, generated from the shared character
library src/engines/character/characters.ts). One function, used by the Cycles backend and by the look-dev labs.

  rig, suit, parts = builder.build('researcher-hb04')

The rig carries custom properties fae_identity, fae_identity_hash (the library's hash of the whole definition) and
fae_height, so a render report can prove which character it drew.
"""
import json
import os

import costume
import mh
import pose

HERE = os.path.dirname(os.path.abspath(__file__))
IDENTITIES = os.path.join(HERE, 'identities.json')
SYSTEM_MAJOR = {'sealed-suit': 0}


def load(ident, path=IDENTITIES):
    with open(path) as f:
        data = json.load(f)
    assert data.get('schema') == 2, f'{path}: identity schema {data.get("schema")} (expected 2)'
    if ident not in data['characters']:
        raise KeyError(f'unknown identity {ident!r} (known: {", ".join(sorted(data["characters"]))})')
    return data['characters'][ident]


def check_record(rec):
    cin = rec['cinematic']
    if cin['system'] not in SYSTEM_MAJOR:
        raise ValueError(f"costume system {cin['system']!r} is not implemented")
    major = int(cin['systemVersion'].split('.')[0])
    if major != SYSTEM_MAJOR[cin['system']]:
        raise ValueError(f"{cin['system']} {cin['systemVersion']}: this builder implements major {SYSTEM_MAJOR[cin['system']]}")
    if cin['preset'] not in costume.ROLES:
        raise ValueError(f"unknown preset {cin['preset']!r}")


def build(ident, name=None, record=None):
    """Body (MakeHuman CC0, scaled to the identity's height) + sealed-suit costume. Returns (rig, suit, parts)."""
    rec = record or load(ident)
    check_record(rec)
    cin = rec['cinematic']
    b = cin['body']
    rig, body = mh.build(name=name or ident, target_height=rec['height'], gender=b['gender'], muscle=b['muscle'], weight=b['weight'],
                         proportions=b.get('proportions', 0.5), height=0.5)
    suit, parts = costume.dress(rig, body, cin['preset'], cin['helmet'], marking=cin.get('marking'))
    pose.reset(rig)
    rig['fae_identity'] = ident
    rig['fae_identity_hash'] = rec['identityHash']
    rig['fae_height'] = rec['height']
    print(f"IDENTITY {ident} {rec['identityHash']}", flush=True)
    return rig, suit, parts
