/**
 * The character a cast member is drawn as: the library definition, with the cinematic body replaced by a generated
 * one when the cast member names a character spec (`cast[].body`, docs/character-system/
 * GENERATED_BODIES_IN_PRODUCTION.md).
 *
 * The generated body is identified by its generation request hash, computed from the spec alone (equal requests build
 * equal geometry: `character generate --repeat`), and by the keys of the generator's sources and assets as they are
 * now. Whether that body has actually been built is the pipeline's concern (src/pipeline/generated-bodies.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../../core/paths.js';
import type { ProductionSpec } from '../../core/schema.js';
import { characters, type CharacterDef } from './characters.js';
import * as cs from './system/index.js';

/** Where a generated body is written (output/_characters/<id>/<requestHash>/, as `character generate` does). */
export const generatedBodyDir = (id: string, requestHash: string) => path.join(paths.output, '_characters', id, requestHash);

/** The JSON of a file. The parser quotes the text around a fault, line breaks included: its message is made one line, as below. */
export function readJsonFile(file: string): unknown {
  const text = fs.readFileSync(file, 'utf8');
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`not valid JSON: ${(e as Error).message.replace(/\s+/g, ' ')}`, { cause: e });
  }
}

/**
 * The character spec in a file. What is wrong with one is said in a single line, path and reason: a reader of these messages
 * (`fae validate`, the preflight, the production plan) prints the first line only, and the schema's own message is a page of JSON.
 */
export function readCharacterSpec(file: string): cs.CharacterSpec {
  const r = cs.CharacterSpec.safeParse(readJsonFile(file));
  if (r.success) return r.data;
  throw new Error(`not a valid character spec: ${r.error.issues.map((i) => `${i.path.join('.') || 'the file'}: ${i.message}`).join('; ')}`, { cause: r.error });
}

/** A cast member's generated body as it would be made now. */
export interface GeneratedBodyRef {
  /** Repo-relative spec path as written in the production spec. */
  spec: string;
  id: string;
  /** Stature the spec asks for (metres). */
  height: number;
  requestHash: string;
  generator: string;
  /** what the body is built from besides its request: the keys of the generator's sources and of the assets they read (system/generation-inputs.ts) */
  sourceKey: string;
  assetsKey: string;
  dir: string;
  blend: string;
}

/** Read a character spec and compute the generated body it names. Throws on an unreadable or invalid spec. */
export function generatedBodyRef(specPath: string, root = paths.root): GeneratedBodyRef {
  const file = path.resolve(root, specPath);
  const spec = readCharacterSpec(file);
  const req = cs.bodyRequest(spec, { skeletalForm: cs.resolve(spec).body.skeletalForm });
  const provider = cs.BODY_PROVIDERS[req.provider]!;
  const dir = generatedBodyDir(req.id, req.requestHash!);
  return {
    spec: specPath,
    id: req.id,
    height: req.height,
    requestHash: req.requestHash!,
    generator: `${provider.id}@${provider.version}`,
    sourceKey: cs.generatorSourceKey(path.join(paths.root, provider.script)),
    assetsKey: cs.bodyAssetsKey(req),
    dir,
    blend: path.join(dir, 'body.blend'),
  };
}

/**
 * `body.blend` as the drawn character names it: under `output/`, wherever FAE_OUTPUT_DIR puts that folder (builder.py
 * run_path finds it there), so the identity and every key made from it do not depend on the output directory (W24).
 */
const recordedBlend = (ref: GeneratedBodyRef) => ['output', ...path.relative(paths.output, ref.blend).split(path.sep)].join('/');

/** Where that file is now: the reverse of `recordedBlend`; any other path is taken from the checkout. */
export const generatedBlendFile = (blend: string) => (blend.startsWith('output/') ? path.join(paths.output, blend.slice('output/'.length)) : path.resolve(paths.root, blend));

/**
 * The definition with the cinematic body taken from `ref` (the library definition is never modified). The generator is
 * named with what it ran on (`<provider>@<version>+<source key>.<assets key>`): a body generated again from other
 * sources or assets has the same request and place, and this moves the identity hash, and with it the identity model,
 * the Blender build cache, the Cycles frames and the shot (W23).
 */
export function withGeneratedBody(def: CharacterDef, ref: GeneratedBodyRef): CharacterDef {
  if (!def.cinematic) throw new Error(`${def.id} has no cinematic build: a generated body is used by the cinematic builder only`);
  return {
    ...def,
    cinematic: { ...def.cinematic, generated: { spec: ref.spec, requestHash: ref.requestHash, generator: `${ref.generator}+${ref.sourceKey}.${ref.assetsKey}`, blend: recordedBlend(ref) } },
  };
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
