"""
Character identity for the look-dev labs. Identities are defined once, in the shared character library
(src/engines/character/characters.ts, `cinematic` block), and exported for Python to
src/engines/cycles/blender/identities.json by `npm run fae -- characters export`. This module keeps the labs' API.
The hash is the library's hash of the whole definition, the same one the Cycles backend records.
"""
import builder


def load(ident):
    return builder.load(ident)


def identity_hash(ident):
    return builder.load(ident)['identityHash']
