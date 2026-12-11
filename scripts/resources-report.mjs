#!/usr/bin/env node
/**
 * Human-readable view of the global resource registry (docs/resources/registry.json), no network.
 *
 *   node scripts/resources-report.mjs           print the generated tables (Markdown)
 *   node scripts/resources-report.mjs --write   rewrite the generated part of docs/resources/RESOURCE_REGISTRY.md
 *   node scripts/resources-report.mjs --check   exit 1 if docs/resources/RESOURCE_REGISTRY.md is out of date
 */
import fs from 'node:fs';

const REGISTRY = 'docs/resources/registry.json';
const DOC = 'docs/resources/RESOURCE_REGISTRY.md';
const START = '<!-- generated:start (node scripts/resources-report.mjs --write) -->';
const END = '<!-- generated:end -->';

const cell = (s, max = 60) => {
  const t = String(s ?? '')
    .replace(/\s+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

export function render(reg) {
  const out = [];
  const stages = reg.stages;
  const statuses = reg.statusClasses;
  const res = reg.resources;
  out.push(`Registry checked on ${reg.checkedOn}: ${res.length} resources. A resource can serve several stages, so the stage columns add up to more than the total.`, '');
  out.push(`| status | total | ${stages.map((s) => `S${s.n}`).join(' | ')} |`);
  out.push(`| --- | ---: | ${stages.map(() => '---:').join(' | ')} |`);
  for (const st of statuses) {
    const of = res.filter((r) => r.status === st);
    out.push(`| ${st} | ${of.length} | ${stages.map((s) => of.filter((r) => r.stages.includes(s.n)).length).join(' | ')} |`);
  }
  out.push('');
  out.push('Stages: ' + stages.map((s) => `S${s.n} ${s.name}`).join('; ') + '.', '');

  out.push('## Downloaded and verified', '');
  out.push('Pinned in `config/resources.json`, restored by `scripts/fetch-resources.sh` into `assets/cache/resources/` (git-ignored). None is integrated.', '');
  out.push('| id | version | licence | stages | MB | check |');
  out.push('| --- | --- | --- | --- | ---: | --- |');
  for (const r of res.filter((x) => x.status === 'DOWNLOADED AND VERIFIED')) {
    const mb = r.acquisition.files.reduce((s, f) => s + f.bytes, 0) / 1e6;
    out.push(`| ${r.id} | ${cell(r.version, 40)} | ${cell(r.licence.spdx, 40)} | ${r.stages.join(', ')} | ${mb.toFixed(1)} | ${cell(r.acquisition.check, 110)} |`);
  }
  out.push('');

  for (const s of stages) {
    const of = res.filter((r) => r.stages.includes(s.n));
    out.push(`## Stage ${s.n} — ${s.name} (${of.length})`, '');
    out.push('| id | name | version | licence | read | production | status |');
    out.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const st of statuses) {
      for (const r of of.filter((x) => x.status === st)) {
        out.push(`| ${r.id} | ${cell(r.name, 45)} | ${cell(r.version, 35)} | ${cell(r.licence.spdx, 40)} | ${r.licence.verified ? 'yes' : 'no'} | ${r.productionEligible} | ${r.status} |`);
      }
    }
    out.push('');
  }
  return out.join('\n').trimEnd() + '\n';
}

function merged(doc, body) {
  const a = doc.indexOf(START);
  const b = doc.indexOf(END);
  if (a < 0 || b < a) throw new Error(`${DOC}: generated markers missing`);
  return doc.slice(0, a + START.length) + '\n\n' + body + '\n' + doc.slice(b);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const reg = JSON.parse(fs.readFileSync(REGISTRY, 'utf8'));
  const body = render(reg);
  const mode = process.argv[2];
  if (mode === '--write') {
    fs.writeFileSync(DOC, merged(fs.readFileSync(DOC, 'utf8'), body));
    console.log(`resources-report: wrote ${DOC}`);
  } else if (mode === '--check') {
    const doc = fs.readFileSync(DOC, 'utf8');
    if (merged(doc, body) !== doc) {
      console.error(`resources-report: ${DOC} is out of date; run node scripts/resources-report.mjs --write`);
      process.exit(1);
    }
    console.log('resources-report: up to date');
  } else {
    process.stdout.write(body);
  }
}
