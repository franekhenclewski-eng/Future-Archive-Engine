/**
 * The build of a cinematic identity by name: `<character>-<identity hash>-<source hash>`, the folder of its identity asset
 * (cycles identity-assets.ts builds it with Blender) and the `asset` of its measurements (measurements.ts).
 *
 * A changed definition (identity hash) or a changed builder (source hash of the Python files that shape the character) is
 * another build. The names are this engine's, not the cycles engine's, because the locomotion plan has to know whether a
 * measured foot is the foot of the character that is drawn now, and it is planned where the cycles engine cannot be
 * imported (character never depends on it).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { paths } from '../../core/paths.js';
import type { CharacterDef } from './characters.js';
import { IDENTITIES_FILE, identityHash } from './identity.js';

/** Python sources that change the character's geometry, rig or materials (not the shot adapter), beside IDENTITIES_FILE. */
export const IDENTITY_SOURCES = ['identity_asset.py', 'builder.py', 'mh.py', 'costume.py', 'materials.py', 'pose.py', 'acting.py', 'legs.py', 'identities.json'];

const BLENDER_CONFIG = 'config/blender.json';
const sourceFile = (f: string) => path.join(paths.root, path.dirname(IDENTITIES_FILE), f);

/** The Blender of the production role (config/blender.json; the whole file is read by cycles blender-env.ts). */
const productionBlender = () => z.object({ roles: z.object({ production: z.string() }) }).parse(JSON.parse(fs.readFileSync(path.join(paths.root, BLENDER_CONFIG), 'utf8'))).roles.production;

const hashes = new Map<string, { files: string; hash: string }>();
/** A changed file has another size or another change time: the sources are read again only then (every plan asks). */
const stamp = () =>
  [path.join(paths.root, BLENDER_CONFIG), ...IDENTITY_SOURCES.map(sourceFile)]
    .map((f) => fs.statSync(f, { bigint: true }))
    .map((s) => `${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.ino}`)
    .join(' ');

/**
 * Hash of the builder sources and the production Blender pin (config/blender.json). The pin is part of it because a
 * model built by another Blender is a different build (the 4.5 and 5.0 scene builds differ by vertex order and up to
 * 0.07 mm, docs/BLENDER_ENVIRONMENT.md): without it, moving the production role would have reused the old models.
 */
export function identitySourceHash(blender?: string): string {
  const files = stamp();
  const known = hashes.get(blender ?? '');
  if (known?.files === files) return known.hash;
  const h = crypto.createHash('sha256');
  h.update(`blender:${blender ?? productionBlender()}`);
  for (const f of IDENTITY_SOURCES) {
    h.update(f);
    h.update(fs.readFileSync(sourceFile(f)));
  }
  const hash = h.digest('hex').slice(0, 12);
  hashes.set(blender ?? '', { files, hash });
  return hash;
}

/**
 * The name's identity part: the character id, or for a generated cinematic body (cast[].body) the id with the generation
 * request, so the variant and the library character never prune each other's assets.
 */
export function identityAssetBase(def: CharacterDef): string {
  const g = def.cinematic?.generated;
  return g ? `${def.id}-gen-${g.requestHash.slice(0, 8)}` : def.id;
}

/**
 * The name of the character's build. The place of a generated body's file is left out of the identity in it: that file
 * lies under the output folder (cinematic.generated.blend), and the same body in another output folder is the same build.
 * The committed measurements name the build they were taken from, whatever folder it was in.
 */
export function identityAssetName(def: CharacterDef, sourceHash = identitySourceHash()): string {
  const g = def.cinematic?.generated;
  const placeless = g ? { ...def, cinematic: { ...def.cinematic!, generated: { ...g, blend: '' } } } : def;
  return `${identityAssetBase(def)}-${identityHash(placeless)}-${sourceHash}`;
}
