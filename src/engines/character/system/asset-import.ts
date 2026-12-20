/**
 * Safe import of external character assets (internal Stage 2 Part III, global stage 3;
 * docs/character-system/ASSET_VALIDATION.md).
 *
 * External assets are data. Every file is parsed by a reader that knows its format and accepts only the keys FAE uses;
 * nothing in an asset is executed, evaluated or followed outside the asset's own directory:
 *  - MakeHuman `.mhclo` (proxy fitting): header keys and the vertex table; `obj_file` and `material` must be plain file
 *    names in the same directory (no path, no `..`); every reference must index the base mesh; the `delete_verts`
 *    section is read and reported but never applied (the anatomy is never cut);
 *  - MakeHuman `.mhmat` (material): only colours, texture names and flags are read; `shader`, `shaderParam`,
 *    `shaderConfig` and `shaderDefine` lines point at GLSL programs of MakeHuman's viewer and are ignored (listed);
 *  - Wavefront `.obj`: `v`, `vt`, `vn`, `f`, `g`, `o`, `s`, `usemtl` only; `mtllib` is ignored (materials come from
 *    the mhmat); face indices must be in range;
 *  - every file needs a licence statement FAE can verify (the CC0 header of the MakeHuman assets, or a licence file
 *    committed next to it, ASSET_STRATEGY.md) and is fingerprinted (sha256) for provenance.
 *
 * Pure: text in, findings out. The pipeline reads the files (src/pipeline/appearance.ts).
 */

export type Severity = 'error' | 'warning' | 'info';
export interface ImportFinding {
  file: string;
  severity: Severity;
  message: string;
}

/** A name that stays in the asset's directory: no separators, no parent references, no absolute paths. */
export function isPlainFileName(name: string): boolean {
  return /^[A-Za-z0-9_.-]+$/.test(name) && name !== '.' && name !== '..' && !name.includes('..');
}

/** A path relative to an asset root that cannot escape it. */
export function isContainedPath(rel: string): boolean {
  if (!rel || rel.startsWith('/') || rel.includes('\\') || /^[A-Za-z]:/.test(rel)) return false;
  return rel.split('/').every((p) => p !== '' && p !== '.' && p !== '..' && /^[A-Za-z0-9_.-]+$/.test(p));
}

const CC0 = /released as CC0|CC0 1\.0|creativecommons\.org\/publicdomain\/zero/i;

export function licenceOf(text: string): 'CC0-1.0' | undefined {
  return CC0.test(
    text
      .split(/\r\n?|\n/)
      .slice(0, 40)
      .join('\n'),
  )
    ? 'CC0-1.0'
    : undefined;
}

export interface MhcloSummary {
  name?: string;
  objFile?: string;
  material?: string;
  zDepth?: number;
  vertices: number;
  /** fitted vertices with a negative barycentric weight: their position extrapolates beyond the reference triangle */
  nonConvex: number;
  deleteVerts: number;
  licence?: string;
}

const MHCLO_KEYS = new Set([
  'uuid',
  'basemesh',
  'tag',
  'name',
  'obj_file',
  'x_scale',
  'y_scale',
  'z_scale',
  'z_depth',
  'max_pole',
  'material',
  'verts',
  'delete_verts',
  'special_pose',
  'version',
  'author',
  'license',
  'description',
  'homepage',
  'weights',
  'offset',
  'vertexboneweights_file',
]);

/**
 * How many distinct integers the inclusive integer spans [a, b] cover (overlapping and repeated spans counted once; an
 * empty span, b < a, covers none).
 */
export function distinctInSpans(spans: readonly (readonly [number, number])[]): number {
  const sorted = [...spans].sort((x, y) => x[0] - y[0]);
  let total = 0;
  let end = -Infinity;
  for (const [a, b] of sorted) {
    if (b < a || b <= end) continue;
    total += b - Math.max(a, end + 1) + 1;
    end = b;
  }
  return total;
}

export function validateMhclo(file: string, text: string, baseVertices: number): { summary: MhcloSummary; findings: ImportFinding[] } {
  const f: ImportFinding[] = [];
  const add = (severity: Severity, message: string) => f.push({ file, severity, message });
  const s: MhcloSummary = { vertices: 0, nonConvex: 0, deleteVerts: 0, licence: licenceOf(text) };
  const scales = new Set<string>();
  // the spans delete_verts lists, counted once each vertex at the end: an index or a range may repeat or overlap another
  // (a span per entry, never a value per vertex: a file of many full-mesh ranges stays as cheap to read as its lines)
  const spans: [number, number][] = [];
  let section: 'header' | 'verts' | 'delete' = 'header';
  let lineNo = 0;
  for (const raw of text.split(/\r\n?|\n/)) {
    lineNo++;
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const p = line.split(/\s+/);
    if (section === 'verts' && /^\d/.test(p[0]!)) {
      if (p.length !== 9 && p.length !== 1) {
        add('error', `line ${lineNo}: a vertex line has ${p.length} fields (9 or 1 expected)`);
        continue;
      }
      const refs = (p.length === 9 ? p.slice(0, 3) : p).map(Number);
      if (refs.some((r) => !Number.isInteger(r) || r < 0 || r >= baseVertices)) add('error', `line ${lineNo}: base vertex index outside 0..${baseVertices - 1}`);
      if (p.length === 9 && p.slice(3).some((x) => !Number.isFinite(Number(x)))) add('error', `line ${lineNo}: a weight or offset is not a number`);
      if (p.length === 9 && p.slice(3, 6).some((x) => Number(x) < -1e-6)) s.nonConvex++;
      s.vertices++;
      continue;
    }
    if (section === 'delete' && /^\d/.test(p[0]!)) {
      // single indices and ranges written "a - b"
      for (const m of line.matchAll(/(\d+)\s*-\s*(\d+)|(\d+)/g)) {
        if (m[3] !== undefined) {
          const i = Number(m[3]);
          if (!Number.isInteger(i) || i < 0 || i >= baseVertices) add('error', `line ${lineNo}: delete_verts index ${i} outside 0..${baseVertices - 1}`);
          else spans.push([i, i]);
        } else {
          const a = Number(m[1]);
          const b = Number(m[2]);
          if (a < 0 || b < a || b >= baseVertices) add('error', `line ${lineNo}: delete_verts range ${a} - ${b} outside 0..${baseVertices - 1}`);
          else spans.push([a, b]);
        }
      }
      continue;
    }
    const key = p[0]!;
    if (!MHCLO_KEYS.has(key)) {
      add('warning', `line ${lineNo}: unknown key ${key} (ignored)`);
      continue;
    }
    // only `verts` and `delete_verts` start a section; other keys may follow `verts 0` (shoes02, bob01: `material`)
    // and the vertex table goes on after them, as in MakeHuman's own reader
    if (key === 'verts') section = 'verts';
    else if (key === 'delete_verts') section = 'delete';
    if (key === 'name') s.name = p.slice(1).join(' ');
    if (key === 'obj_file') s.objFile = p[1];
    if (key === 'material') s.material = p[1];
    if (key === 'z_depth') s.zDepth = Number(p[1]);
    if (key.endsWith('_scale')) {
      scales.add(key[0]!);
      const [a, b, r] = p.slice(1).map(Number);
      if (![a, b].every((x) => Number.isInteger(x) && x! >= 0 && x! < baseVertices) || !(r! > 0)) add('error', `line ${lineNo}: ${key} needs two base vertex indices and a positive reference`);
    }
    if (key === 'vertexboneweights_file' || key === 'weights') add('info', `line ${lineNo}: ${key} is not used (weights come from the skin the proxy references)`);
  }
  s.deleteVerts = distinctInSpans(spans);
  if (!s.objFile) add('error', 'no obj_file');
  else if (!isPlainFileName(s.objFile)) add('error', `obj_file ${s.objFile} is not a plain file name in the asset's directory`);
  if (s.material && !isPlainFileName(s.material) && !/^\.\.\/materials\/[A-Za-z0-9_.-]+$/.test(s.material)) add('error', `material ${s.material} leaves the asset's directory`);
  if (scales.size !== 3) add('error', `x/y/z_scale incomplete (${[...scales].sort().join('') || 'none'})`);
  if (!s.vertices) add('error', 'no fitted vertices');
  // delete_verts index the base mesh, helper vertices included (bounded by baseVertices above); only the body vertices
  // among them are masked
  if (s.deleteVerts) add('info', `delete_verts lists ${s.deleteVerts} base-mesh vertices, helpers included: used as a render mask only, on the body vertices among them (the body geometry is kept)`);
  if (s.nonConvex) add('info', `${s.nonConvex} of ${s.vertices} fitted vertices have a negative barycentric weight: fitted on the final body, never moved by blended bone transforms`);
  if (!s.licence) add('error', 'no licence statement FAE can verify in the header');
  return { summary: s, findings: f };
}

export interface MhmatSummary {
  name?: string;
  diffuseTexture?: string;
  normalmapTexture?: string;
  transparent?: boolean;
  ignored: string[];
  licence?: string;
}

const MHMAT_READ = new Set(['name', 'tag', 'diffuseTexture', 'normalmapTexture', 'transparent', 'diffuseColor', 'opacity']);
const MHMAT_IGNORED = /^(shader|shaderParam|shaderConfig|shaderDefine)$/;

export function validateMhmat(file: string, text: string): { summary: MhmatSummary; findings: ImportFinding[] } {
  const f: ImportFinding[] = [];
  const s: MhmatSummary = { ignored: [], licence: licenceOf(text) };
  let lineNo = 0;
  for (const raw of text.split('\n')) {
    lineNo++;
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [key, ...v] = line.split(/\s+/);
    if (MHMAT_IGNORED.test(key!)) {
      s.ignored.push(`${key} ${v.join(' ')}`);
      continue;
    }
    if (!MHMAT_READ.has(key!)) continue;
    if (key === 'name') s.name = v.join(' ');
    if (key === 'transparent') s.transparent = v[0] === 'True';
    if (key === 'diffuseTexture' || key === 'normalmapTexture') {
      if (!isPlainFileName(v[0] ?? '')) f.push({ file, severity: 'error', message: `line ${lineNo}: ${key} ${v[0]} is not a plain file name in the asset's directory` });
      else s[key] = v[0];
    }
  }
  if (s.ignored.length) f.push({ file, severity: 'info', message: `${s.ignored.length} shader line(s) ignored (MakeHuman viewer GLSL; never loaded)` });
  if (!s.licence) f.push({ file, severity: 'error', message: 'no licence statement FAE can verify in the header' });
  return { summary: s, findings: f };
}

export interface ObjSummary {
  vertices: number;
  uvs: number;
  faces: number;
}

const OBJ_KEYS = new Set(['v', 'vt', 'vn', 'f', 'g', 'o', 's', 'usemtl']);

export function validateObj(file: string, text: string): { summary: ObjSummary; findings: ImportFinding[] } {
  const f: ImportFinding[] = [];
  const s: ObjSummary = { vertices: 0, uvs: 0, faces: 0 };
  const faces: number[][] = [];
  let unknown = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [key, ...v] = line.split(/\s+/);
    if (key === 'mtllib') {
      f.push({ file, severity: 'info', message: `mtllib ${v.join(' ')} ignored (materials come from the mhmat)` });
      continue;
    }
    if (!OBJ_KEYS.has(key!)) {
      unknown++;
      continue;
    }
    if (key === 'v') s.vertices++;
    else if (key === 'vt') s.uvs++;
    else if (key === 'f') {
      s.faces++;
      faces.push(v.map((x) => Number(x.split('/')[0])));
    }
  }
  if (unknown) f.push({ file, severity: 'warning', message: `${unknown} line(s) of unknown kind ignored` });
  const bad = faces.filter((fc) => fc.length < 3 || fc.some((i) => !Number.isInteger(i) || i === 0 || Math.abs(i) > s.vertices)).length;
  if (bad) f.push({ file, severity: 'error', message: `${bad} face(s) with fewer than 3 vertices or an index out of range` });
  if (!s.vertices || !s.faces) f.push({ file, severity: 'error', message: 'no geometry' });
  return { summary: s, findings: f };
}

/** The fitted vertex count of an mhclo must equal its obj's vertex count. */
export function crossCheck(mhclo: MhcloSummary, obj: ObjSummary, file: string): ImportFinding[] {
  return mhclo.vertices === obj.vertices ? [] : [{ file, severity: 'error', message: `mhclo fits ${mhclo.vertices} vertices, the obj has ${obj.vertices}` }];
}
