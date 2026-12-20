/**
 * glTF 2.0 / GLB reader for external assets (internal Stage 2 Part IV, global stage 3;
 * docs/character-system/GLTF_ADAPTER.md).
 *
 * glTF is FAE's first third-party format: it is what free asset libraries publish most (CC0 kits, Khronos samples),
 * Blender and Three.js both read it, and its content is pure data (JSON + binary buffers): there is nothing to execute.
 * FBX (proprietary, binary SDK), USD (composition can reference other files and run plug-ins) and third-party
 * `.blend` files (can carry Python that runs on open) are not read; the ranking is in the doc.
 *
 * What the reader does, without Blender and without executing or following anything:
 *  - parses a GLB container (magic, version 2, JSON chunk, optional BIN chunk) or a `.gltf` JSON text;
 *  - refuses URIs that leave the asset's directory: only plain file names next to the asset, or base64 `data:` URIs;
 *    `http(s):`, `file:`, absolute paths and `..` are errors (nothing is fetched);
 *  - refuses `extensionsRequired` FAE cannot honour (an asset that needs them would render wrong), and lists every
 *    used extension the renderers drop, so no feature is lost silently;
 *  - checks every accessor and buffer view against its buffer (no read past the end), counting an accessor's bytes
 *    with a byteStride only when the stride is one glTF allows (a multiple of 4 from 4 to 252, at least one element,
 *    at most the view's byteLength);
 *  - reports geometry (meshes, primitives, vertices, triangles), skins (joint counts, influences per vertex),
 *    morph targets, animations, materials (and which features each uses), images and the bounding box;
 *  - reads the scale: glTF is metres and +Y up by specification; a figure whose height is not a plausible metre value
 *    is reported (an asset exported in centimetres is 100× too tall), with the conversion FAE applies (+Y up → +Z up).
 *
 * Pure: bytes in, summary and findings out. Fingerprinting (sha256 of the bytes) is the caller's, as for the
 * MakeHuman readers (asset-import.ts).
 */
import { isPlainFileName, type ImportFinding } from './asset-import.js';

export const GLTF_READER_VERSION = '1.0.1';

/** Extensions both renderers honour (Three.js GLTFLoader natively; Blender's importer to the Principled BSDF). */
export const GLTF_SUPPORTED_EXTENSIONS = [
  'KHR_materials_clearcoat',
  'KHR_materials_transmission',
  'KHR_materials_volume',
  'KHR_materials_ior',
  'KHR_materials_sheen',
  'KHR_materials_specular',
  'KHR_materials_emissive_strength',
  'KHR_materials_unlit',
  'KHR_texture_transform',
  'KHR_mesh_quantization',
] as const;

/** Extensions one renderer drops or approximates: accepted, reported per asset. */
export const GLTF_PARTIAL_EXTENSIONS: Record<string, string> = {
  KHR_materials_anisotropy: "Blender's importer maps it approximately (no anisotropy rotation texture)",
  KHR_materials_iridescence: "Blender's importer ignores it",
  KHR_materials_dispersion: 'Three.js approximates it; Blender ignores it',
  KHR_texture_basisu: 'needs a KTX2 transcoder in Three.js; Blender cannot read it',
  EXT_texture_webp: 'Blender reads it; older Three.js builds need a WebP-capable browser',
  KHR_draco_mesh_compression: 'needs the Draco decoder in Three.js; Blender reads it',
  EXT_meshopt_compression: 'needs the meshopt decoder in Three.js; Blender cannot read it',
  KHR_lights_punctual: 'lights in an asset are ignored by FAE (lighting comes from the scene)',
  KHR_materials_variants: 'only the default variant is used',
};

const COMPONENT_BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_COUNT: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

export interface GltfMaterialSummary {
  name: string;
  alphaMode: 'OPAQUE' | 'MASK' | 'BLEND';
  doubleSided: boolean;
  /** textures and factors in use: baseColor, metallicRoughness, normal, occlusion, emissive, and extension names */
  features: string[];
}

export interface GltfSummary {
  container: 'glb' | 'gltf';
  generator?: string;
  version: string;
  meshes: number;
  primitives: number;
  vertices: number;
  triangles: number;
  skins: Array<{ name?: string; joints: number }>;
  /** influences per vertex the file can carry: 4 per JOINTS_n set */
  maxInfluences: number;
  morphTargets: number;
  animations: number;
  materials: GltfMaterialSummary[];
  images: Array<{ name?: string; mimeType?: string; source: 'bufferView' | 'data-uri' | 'file' }>;
  /** axis-aligned bounds of all POSITION accessors in their mesh space (glTF: metres, +Y up) */
  bounds?: { min: [number, number, number]; max: [number, number, number] };
  /** height along +Y in metres, and the scale FAE would read it at */
  height?: number;
  units: 'metres' | 'centimetres?' | 'millimetres?' | 'unknown';
  extensionsUsed: string[];
  extensionsRequired: string[];
  /** files next to the asset the reader would have to load (it does not load them) */
  externalFiles: string[];
  conversion: string;
}

export interface GltfReadResult {
  summary?: GltfSummary;
  findings: ImportFinding[];
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

/** Split a GLB container into its JSON text and BIN chunk; findings for a malformed container. */
export function parseGlb(file: string, bytes: Uint8Array): { json?: string; bin?: Uint8Array; findings: ImportFinding[] } {
  const f: ImportFinding[] = [];
  const err = (message: string) => ({ findings: [...f, { file, severity: 'error' as const, message }] });
  if (bytes.length < 20) return err('too short for a GLB');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) return err('not a GLB (magic is not "glTF")');
  const version = dv.getUint32(4, true);
  if (version !== 2) return err(`GLB version ${version}: only glTF 2.0 is read`);
  const total = dv.getUint32(8, true);
  if (total > bytes.length) return err(`header length ${total} exceeds the file (${bytes.length} bytes)`);
  let off = 12;
  let json: string | undefined;
  let bin: Uint8Array | undefined;
  while (off + 8 <= total) {
    const len = dv.getUint32(off, true);
    const type = dv.getUint32(off + 4, true);
    if (off + 8 + len > total) return err(`chunk at ${off} runs past the end of the file`);
    const body = bytes.subarray(off + 8, off + 8 + len);
    if (type === 0x4e4f534a) {
      if (json !== undefined) return err('two JSON chunks');
      json = new TextDecoder('utf-8', { fatal: true }).decode(body);
    } else if (type === 0x004e4942) {
      if (bin) return err('two BIN chunks');
      bin = body;
    } else f.push({ file, severity: 'info', message: `unknown chunk type 0x${type.toString(16)} skipped` });
    off += 8 + len; // chunk lengths include their padding (4-aligned by specification)
  }
  if (json === undefined) return err('no JSON chunk');
  return { json, bin, findings: f };
}

function uriKind(uri: string): 'data' | 'file' | 'refused' | 'malformed' {
  if (/^data:[a-z/+.-]+;base64,/i.test(uri)) return 'data';
  let name: string;
  try {
    name = decodeURIComponent(uri);
  } catch {
    // a malformed percent-escape (e.g. "%ZZ") names no file: refused with its own finding, not a thrown URIError
    return 'malformed';
  }
  return isPlainFileName(name) ? 'file' : 'refused';
}

const uriRefusal = (k: ReturnType<typeof uriKind>): string | null =>
  k === 'refused' ? "leaves the asset's directory or is remote (not followed)" : k === 'malformed' ? 'has a malformed percent-escape (not followed)' : null;

/** A JSON object (not null, not an array): what every member of a glTF array of objects must be. */
const isObject = (v: unknown): v is Record<string, Json> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** The JSON type of a value, for a finding: the value itself is never converted (an object may not convert). */
const jsonType = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
/** An index, offset, length or count: a non-negative integer. Nothing else is used as a key ("0", [0]) or a size. */
const isUint = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
/** Why a value is not a non-negative integer, for a finding (null when it is one). */
const notUint = (v: unknown): string | null => (isUint(v) ? null : v === undefined ? 'missing' : `${typeof v === 'number' ? v : jsonType(v)}, not a non-negative integer`);
/** An accessor's element count; 0 when it is invalid (that accessor has its own finding). */
const countOf = (a: Json): number => (isUint(a?.count) ? a.count : 0);
/** The top-level lists the reader reads: one of another type is refused, not read as empty. */
const TOP_LEVEL_ARRAYS = ['extensionsUsed', 'extensionsRequired', 'buffers', 'bufferViews', 'accessors', 'images', 'meshes', 'materials', 'nodes', 'skins', 'animations', 'cameras'];

/** Read a glTF asset: `bytes` is a GLB, or the UTF-8 text of a .gltf. */
export function readGltf(file: string, bytes: Uint8Array): GltfReadResult {
  const isGlb = bytes.length >= 4 && bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46;
  const findings: ImportFinding[] = [];
  const add = (severity: ImportFinding['severity'], message: string) => findings.push({ file, severity, message });
  let text: string;
  let bin: Uint8Array | undefined;
  if (isGlb) {
    const g = parseGlb(file, bytes);
    findings.push(...g.findings);
    if (g.json === undefined) return { findings };
    text = g.json;
    bin = g.bin;
  } else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      add('error', 'not UTF-8 text and not a GLB');
      return { findings };
    }
  }
  let j: Json;
  try {
    j = JSON.parse(text);
  } catch (e) {
    add('error', `JSON does not parse: ${(e as Error).message}`);
    return { findings };
  }
  if (!j || typeof j !== 'object' || !j.asset || typeof j.asset.version !== 'string') {
    add('error', 'no asset.version: not a glTF document');
    return { findings };
  }
  if (!/^2\./.test(j.asset.version)) {
    add('error', `glTF ${j.asset.version}: only 2.x is read`);
    return { findings };
  }
  if (j.asset.generator !== undefined && typeof j.asset.generator !== 'string') add('error', `asset.generator is ${jsonType(j.asset.generator)}, not a string`);
  // a string extensionsRequired would otherwise skip the required-extension check, a non-list buffers every buffer
  for (const k of TOP_LEVEL_ARRAYS) if (j[k] !== undefined && !Array.isArray(j[k])) add('error', `${k} is ${jsonType(j[k])}, not an array`);
  const arr = (k: string): Json[] => (Array.isArray(j[k]) ? j[k] : []);
  // indices, offsets, lengths and counts are checked before use: a missing one would let a bounds check pass (NaN > x)
  const uints = (what: string, o: Record<string, Json>, required: string[], optional: string[]): boolean => {
    let ok = true;
    for (const k of [...required, ...optional.filter((x) => o[x] !== undefined)]) {
      const why = notUint(o[k]);
      if (why) {
        add('error', `${what}: ${k} is ${why}`);
        ok = false;
      }
    }
    return ok;
  };
  // members are checked, never coerced: a member of the wrong type is an error finding and is skipped (its index kept)
  const objects = (k: string, label: string): Array<Record<string, Json> | undefined> =>
    arr(k).map((v, i) => {
      if (isObject(v)) return v;
      add('error', `${label} ${i} is ${jsonType(v)}, not a JSON object`);
      return undefined;
    });
  const strings = (k: string): string[] =>
    arr(k).flatMap((v, i) => {
      if (typeof v === 'string') return [v];
      add('error', `${k} ${i} is ${jsonType(v)}, not a string`);
      return [];
    });

  // extensions
  const used = strings('extensionsUsed');
  const required = strings('extensionsRequired');
  const supported = new Set<string>(GLTF_SUPPORTED_EXTENSIONS);
  for (const e of required) if (!supported.has(e)) add('error', `required extension ${e} is not supported by both renderers${GLTF_PARTIAL_EXTENSIONS[e] ? ` (${GLTF_PARTIAL_EXTENSIONS[e]})` : ''}`);
  for (const e of used) {
    if (required.includes(e) || supported.has(e)) continue;
    add('warning', `extension ${e} ${GLTF_PARTIAL_EXTENSIONS[e] ?? 'is unknown to FAE: ignored by both renderers'}`);
  }

  // buffers and URIs
  const externalFiles: string[] = [];
  const bufferLen: number[] = [];
  objects('buffers', 'buffer').forEach((b, i) => {
    if (!b) return; // no length: a buffer view on it is refused as on a missing buffer
    const len = typeof b.byteLength === 'number' ? b.byteLength : NaN;
    if (!Number.isInteger(len) || len < 0) add('error', `buffer ${i}: invalid byteLength`);
    if (b.uri === undefined) {
      if (!isGlb || i !== 0) add('error', `buffer ${i}: no uri and not the GLB's BIN chunk`);
      else if (!bin || bin.length < len) add('error', `buffer 0: byteLength ${len} exceeds the BIN chunk (${bin?.length ?? 0})`);
    } else if (typeof b.uri !== 'string') add('error', `buffer ${i}: uri is ${jsonType(b.uri)}, not a string`);
    else {
      const k = uriKind(b.uri);
      const no = uriRefusal(k);
      if (no) add('error', `buffer ${i}: uri "${b.uri.slice(0, 60)}" ${no}`);
      if (k === 'file') externalFiles.push(decodeURIComponent(b.uri));
    }
    bufferLen[i] = len;
  });
  const images = objects('images', 'image').flatMap((im, i): GltfSummary['images'] => {
    if (!im) return [];
    if (im.uri !== undefined) {
      if (typeof im.uri !== 'string') {
        add('error', `image ${i}: uri is ${jsonType(im.uri)}, not a string`);
        return [];
      }
      const k = uriKind(im.uri);
      const no = uriRefusal(k);
      if (no) add('error', `image ${i}: uri "${im.uri.slice(0, 60)}" ${no}`);
      if (k === 'file') externalFiles.push(decodeURIComponent(im.uri));
      return [{ name: im.name, mimeType: im.mimeType, source: k === 'data' ? ('data-uri' as const) : ('file' as const) }];
    }
    if (im.bufferView === undefined) add('error', `image ${i}: neither uri nor bufferView`);
    if (im.mimeType && !/^image\/(png|jpeg|webp|ktx2)$/.test(im.mimeType)) add('warning', `image ${i}: mime type ${im.mimeType} is not read by both renderers`);
    return [{ name: im.name, mimeType: im.mimeType, source: 'bufferView' as const }];
  });

  // buffer views and accessors stay inside their buffers
  const views = objects('bufferViews', 'bufferView');
  const viewSized: boolean[] = [];
  views.forEach((v, i) => {
    if (!v) return;
    if (!uints(`bufferView ${i}`, v, ['buffer', 'byteLength'], ['byteOffset', 'byteStride'])) return; // no size to check
    viewSized[i] = true;
    const end = (v.byteOffset ?? 0) + v.byteLength;
    if (bufferLen[v.buffer] === undefined) add('error', `bufferView ${i}: buffer ${v.buffer} does not exist`);
    else if (end > bufferLen[v.buffer]!) add('error', `bufferView ${i}: ends at ${end}, past its buffer (${bufferLen[v.buffer]})`);
    // glTF 2.0 specification, "Buffer Views" (and bufferView.schema.json: minimum 4, maximum 252, multipleOf 4): a
    // byteStride that is defined is a multiple of four from 4 to 252. 0 does not mean "tightly packed" (no byteStride
    // does), and an accessor's bytes cannot be counted with a stride outside the range: nothing is read against it
    if (v.byteStride !== undefined && (v.byteStride < 4 || v.byteStride > 252 || v.byteStride % 4 !== 0)) {
      add('error', `bufferView ${i}: byteStride ${v.byteStride} is not a multiple of 4 from 4 to 252`);
      viewSized[i] = false;
    } else if (v.byteStride !== undefined && v.byteStride > v.byteLength) {
      // the same section: at most the view's byteLength. Three.js reads count × byteStride bytes, so even one element
      // through a view shorter than its stride reads past the view
      add('error', `bufferView ${i}: byteStride ${v.byteStride} is longer than the view (${v.byteLength} bytes)`);
      viewSized[i] = false;
    }
  });
  const accessors = objects('accessors', 'accessor');
  accessors.forEach((a, i) => {
    if (!a) return;
    if (typeof a.componentType !== 'number') return add('error', `accessor ${i}: componentType is ${jsonType(a.componentType)}, not a number`);
    if (typeof a.type !== 'string') return add('error', `accessor ${i}: type is ${jsonType(a.type)}, not a string`);
    const size = (COMPONENT_BYTES[a.componentType] ?? 0) * (TYPE_COUNT[a.type] ?? 0);
    if (!size) return add('error', `accessor ${i}: unknown componentType ${a.componentType} or type ${a.type}`);
    if (!uints(`accessor ${i}`, a, ['count'], ['bufferView', 'byteOffset'])) return;
    if (a.bufferView === undefined) return; // all zeros (or sparse): nothing to read past
    const v = views[a.bufferView];
    if (!v) return add('error', `accessor ${i}: bufferView ${a.bufferView} does not exist`);
    if (!viewSized[a.bufferView]) return; // the view has its own finding: no length to read against
    // glTF 2.0 specification, "Accessing Data from Buffer Views": a defined stride is at least the accessor's element
    // size (elements do not overlap), so `need` below never counts fewer bytes than a loader reads. The same section
    // wants a multiple of the component size, which a multiple of four is for every component type (1, 2 or 4 bytes)
    if (v.byteStride !== undefined && v.byteStride < size) return add('error', `accessor ${i}: byteStride ${v.byteStride} of bufferView ${a.bufferView} is shorter than one element (${size} bytes)`);
    const stride = v.byteStride ?? size;
    const need = (a.byteOffset ?? 0) + (a.count > 0 ? stride * (a.count - 1) + size : 0);
    if (need > v.byteLength) add('error', `accessor ${i}: needs ${need} bytes, its bufferView has ${v.byteLength}`);
  });

  // geometry
  let primitives = 0;
  let vertices = 0;
  let triangles = 0;
  let morphTargets = 0;
  let maxInfluences = 0;
  let lo: [number, number, number] | undefined;
  let hi: [number, number, number] | undefined;
  for (const m of objects('meshes', 'mesh')) {
    if (!m) continue;
    for (const [pi, p] of (Array.isArray(m.primitives) ? m.primitives : []).entries()) {
      if (!isObject(p)) {
        add('error', `mesh ${m.name ?? '?'}: primitive ${pi} is ${jsonType(p)}, not a JSON object`);
        continue;
      }
      primitives++;
      const at = p.attributes?.POSITION;
      if (at !== undefined && !isUint(at)) {
        add('error', `mesh ${m.name ?? '?'}: POSITION is ${notUint(at)}`);
        continue;
      }
      const pos = at === undefined ? undefined : accessors[at];
      if (!pos) {
        add('error', `mesh ${m.name ?? '?'}: a primitive has no POSITION`);
        continue;
      }
      vertices += countOf(pos);
      const mode = p.mode ?? 4;
      if (p.indices !== undefined && !isUint(p.indices)) add('error', `mesh ${m.name ?? '?'}: indices is ${notUint(p.indices)}`);
      const n = p.indices !== undefined ? (isUint(p.indices) ? countOf(accessors[p.indices]) : 0) : countOf(pos);
      if (mode === 4) triangles += Math.floor(n / 3);
      else if (mode === 5 || mode === 6) triangles += Math.max(0, n - 2);
      else add('info', `mesh ${m.name ?? '?'}: primitive mode ${mode} (points or lines) is not drawn as a surface`);
      if (Array.isArray(pos.min) && Array.isArray(pos.max)) {
        lo = lo ? (lo.map((x, k) => Math.min(x, pos.min[k])) as [number, number, number]) : ([...pos.min] as [number, number, number]);
        hi = hi ? (hi.map((x, k) => Math.max(x, pos.max[k])) as [number, number, number]) : ([...pos.max] as [number, number, number]);
      } else add('warning', `mesh ${m.name ?? '?'}: POSITION has no min/max (required by the specification)`);
      const sets = Object.keys(p.attributes).filter((k) => /^JOINTS_\d+$/.test(k)).length;
      maxInfluences = Math.max(maxInfluences, 4 * sets);
      morphTargets = Math.max(morphTargets, Array.isArray(p.targets) ? p.targets.length : 0);
    }
  }
  if (!primitives) add('error', 'no mesh primitives');
  if (maxInfluences > 4) add('warning', `${maxInfluences} influences per vertex: Three.js skins with the first 4 only (COMPATIBILITY_MATRIX.md)`);
  const skins = objects('skins', 'skin').flatMap((s) => (s ? [{ name: s.name, joints: Array.isArray(s.joints) ? s.joints.length : 0 }] : []));

  // materials
  const materials: GltfMaterialSummary[] = objects('materials', 'material').flatMap((m, i) => {
    if (!m) return [];
    const pbr = m.pbrMetallicRoughness ?? {};
    const features = [
      ...(pbr.baseColorTexture ? ['baseColorTexture'] : []),
      ...(pbr.metallicRoughnessTexture ? ['metallicRoughnessTexture'] : []),
      ...(m.normalTexture ? ['normalTexture'] : []),
      ...(m.occlusionTexture ? ['occlusionTexture'] : []),
      ...(m.emissiveTexture || (Array.isArray(m.emissiveFactor) && m.emissiveFactor.some((x: number) => x > 0)) ? ['emissive'] : []),
      ...Object.keys(m.extensions ?? {}),
    ];
    if (m.occlusionTexture) add('info', `material ${m.name ?? i}: occlusion texture is used by Three.js and ignored by Cycles (it computes occlusion)`);
    return [{ name: m.name ?? `material${i}`, alphaMode: m.alphaMode ?? 'OPAQUE', doubleSided: !!m.doubleSided, features }];
  });

  // scale and axes
  let height: number | undefined;
  let units: GltfSummary['units'] = 'unknown';
  if (lo && hi) {
    height = hi[1] - lo[1];
    if (height >= 0.05 && height <= 5) units = 'metres';
    else if (height > 5 && height <= 500) units = 'centimetres?';
    else if (height > 500) units = 'millimetres?';
    if (units !== 'metres') add('warning', `height ${height.toFixed(2)} along +Y: not a plausible size in metres (${units}); node scales are not applied by this check`);
  }
  const nodesScaled = objects('nodes', 'node').some((n) => n && Array.isArray(n.scale) && n.scale.some((s: number) => Math.abs(s - 1) > 1e-6));
  if (nodesScaled) add('info', 'some nodes carry a scale: the bounds above are in mesh space, before node transforms');
  if (arr('animations').length) add('info', `${arr('animations').length} animation(s): FAE drives characters from its own rig and ignores asset animation`);
  if (arr('cameras').length) add('info', 'cameras in the asset are ignored');

  return {
    summary: {
      container: isGlb ? 'glb' : 'gltf',
      ...(typeof j.asset.generator === 'string' && j.asset.generator ? { generator: j.asset.generator } : {}),
      version: j.asset.version,
      meshes: arr('meshes').length,
      primitives,
      vertices,
      triangles,
      skins,
      maxInfluences,
      morphTargets,
      animations: arr('animations').length,
      materials,
      images,
      ...(lo && hi ? { bounds: { min: lo, max: hi } } : {}),
      ...(height !== undefined ? { height: Math.round(height * 10000) / 10000 } : {}),
      units,
      extensionsUsed: used,
      extensionsRequired: required,
      externalFiles,
      conversion: 'glTF +Y up, metres → FAE/Blender +Z up, metres: (x, y, z) → (x, -z, y); Three.js reads +Y up natively',
    },
    findings,
  };
}

/** Whether a read asset may enter the catalog: no errors. Warnings are recorded with the asset, never dropped. */
export function gltfAccepted(r: GltfReadResult): boolean {
  return !!r.summary && !r.findings.some((f) => f.severity === 'error');
}
