/**
 * The character a cast member is drawn as: the library definition, with the cinematic body replaced by a generated
 * one when the cast member names a character spec (`cast[].body`, docs/character-system/
 * GENERATED_BODIES_IN_PRODUCTION.md).
 *
 * The generated body is identified by its generation request hash, which is computed from the spec alone (equal
 * requests build equal geometry: `character generate --repeat`), so this stays pure: whether the body has actually
 * been built is the pipeline's concern (src/pipeline/generated-bodies.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../../core/paths.js';
import type { ProductionSpec } from '../../core/schema.js';
import { characters, type CharacterDef } from './characters.js';
import * as cs from './system/index.js';

/** Where a generated body is written (output/_characters/<id>/<requestHash>/, as `character generate` does). */
export const generatedBodyDir = (id: string, requestHash: string) => path.join(paths.output, '_characters', id, requestHash);

export interface GeneratedBodyRef {
  /** Repo-relative spec path as written in the production spec. */
  spec: string;
  id: string;
  /** Stature the spec asks for (metres). */
  height: number;
  requestHash: string;
  generator: string;
  dir: string;
  blend: string;
}

/** Read a character spec and compute the generated body it names. Throws on an unreadable or invalid spec. */
export function generatedBodyRef(specPath: string, root = paths.root): GeneratedBodyRef {
  const file = path.resolve(root, specPath);
  const spec = cs.parseCharacterSpec(JSON.parse(fs.readFileSync(file, 'utf8')));
  const req = cs.bodyRequest(spec, { skeletalForm: cs.resolve(spec).body.skeletalForm });
  const provider = cs.BODY_PROVIDERS[req.provider]!;
  const dir = generatedBodyDir(req.id, req.requestHash!);
  return { spec: specPath, id: req.id, height: req.height, requestHash: req.requestHash!, generator: `${provider.id}@${provider.version}`, dir, blend: path.join(dir, 'body.blend') };
}

const rel = (p: string) => {
  const r = path.relative(paths.root, p);
  return r.startsWith('..') || path.isAbsolute(r) ? p : r;
};

/** The definition with the cinematic body taken from `ref` (the library definition is never modified). */
export function withGeneratedBody(def: CharacterDef, ref: GeneratedBodyRef): CharacterDef {
  if (!def.cinematic) throw new Error(`${def.id} has no cinematic build: a generated body is used by the cinematic builder only`);
  return { ...def, cinematic: { ...def.cinematic, generated: { spec: ref.spec, requestHash: ref.requestHash, generator: ref.generator, blend: rel(ref.blend) } } };
}

/** The character a cast member is drawn as (undefined for an unknown cast id or library character). */
export function castCharacter(spec: ProductionSpec, castId: string): CharacterDef | undefined {
  const member = spec.cast.find((m) => m.id === castId);
  const def = member ? characters[member.character] : undefined;
  if (!def || !member?.body) return def;
  return withGeneratedBody(def, generatedBodyRef(member.body));
}

/** Stature agreement between a library character and the generated body that replaces its cinematic body (metres). */
export const GENERATED_HEIGHT_TOLERANCE = 0.005;

/** Why a cast member's `body` cannot be used (empty = it can). */
export function castBodyIssues(spec: ProductionSpec, protectedIds: readonly string[]): string[] {
  const out: string[] = [];
  for (const m of spec.cast) {
    if (!m.body) continue;
    const at = `cast "${m.id}" body "${m.body}"`;
    if (protectedIds.includes(spec.id)) {
      out.push(`${at}: ${spec.id} is a protected production; its characters keep the bodies they were approved with`);
      continue;
    }
    const def = characters[m.character];
    if (!def) continue; // reported as an unknown character
    if (!def.cinematic) {
      out.push(`${at}: character "${def.id}" has no cinematic build, and only the cinematic builder uses a generated body`);
      continue;
    }
    let ref: GeneratedBodyRef;
    try {
      ref = generatedBodyRef(m.body);
    } catch (e) {
      out.push(`${at}: ${(e as Error).message.split('\n')[0]}`);
      continue;
    }
    if (Math.abs(ref.height - def.height) > GENERATED_HEIGHT_TOLERANCE)
      out.push(`${at}: stature ${ref.height} m differs from ${def.id}'s height ${def.height} m (locomotion and framing use the character's height)`);
  }
  return out;
}
