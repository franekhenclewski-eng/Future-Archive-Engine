"""
Character identity and continuity: load an identity record from poc/character-visual/characters.json and hash it.
The hash covers everything that defines how the character looks (body parameters, role, costume version and the
role's colours/modules from costume.ROLES), so two shots that print the same hash show the same character.
"""
import hashlib
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
PATH = os.path.join(HERE, '..', 'characters.json')


def load(ident):
    with open(PATH) as f:
        return json.load(f)['characters'][ident]


def identity_hash(ident):
    import costume

    rec = load(ident)
    payload = {'id': ident, 'record': rec, 'role': costume.ROLES[rec['role']]}
    return hashlib.sha256(json.dumps(payload, sort_keys=True, default=list).encode()).hexdigest()[:16]
