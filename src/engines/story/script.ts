/** Human-readable script / shot list (Markdown) generated from the spec — for review and approval. */
import type { ProductionSpec } from '../../core/schema.js';
import { buildTimeline } from '../../core/timeline.js';

const fmt = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

export function renderScript(spec: ProductionSpec): string {
  const tl = buildTimeline(spec);
  const out: string[] = [
    `# ARCHIVE ${String(spec.archiveNumber).padStart(3, '0')} — ${spec.title.toUpperCase()}`,
    '',
    `> ${spec.logline}`,
    '',
    `**Topic:** ${spec.topic}  `,
    `**Setting:** ${spec.setting.location}, ${spec.setting.era}. ${spec.setting.description}  `,
    `**Runtime:** ${tl.duration.toFixed(1)} s · ${spec.shots.length} shots · ${spec.format.width}x${spec.format.height} @ ${spec.format.fps} fps  `,
    `**Voice:** ${spec.voice.provider}/${spec.voice.voice} (${spec.voice.treatment})`,
    '',
    '## Concept',
    '',
    `- **Premise:** ${spec.concept.premise}`,
    `- **Hook:** ${spec.concept.hook}`,
    `- **Twist:** ${spec.concept.twist}`,
    `- **Ending:** ${spec.concept.ending}`,
    '',
  ];
  if (spec.alternatives.length) {
    out.push('### Alternatives considered', '');
    for (const a of spec.alternatives) out.push(`- *${a.title}* (score ${a.score ?? '-'}) — ${a.premise}`);
    out.push('');
  }
  out.push('## Narration', '');
  spec.shots.forEach((s, i) => s.narration.forEach((n) => out.push(`- \`${fmt(tl.shots[i].start + n.at)}\` ${n.text}`)));
  out.push('', '## Shot list', '');
  spec.shots.forEach((s, i) => {
    const ts = tl.shots[i];
    out.push(`### ${s.id} · ${s.beat.toUpperCase()} · ${fmt(ts.start)}–${fmt(ts.end)} (${s.duration}s)`, '');
    out.push(s.description, '');
    out.push(`- **Camera:** ${s.camera.size}, ${s.camera.lens}mm, ${s.camera.rig.type}${s.camera.handheld > 0.3 ? ', handheld' : ''}${s.camera.roll ? `, roll ${s.camera.roll}°` : ''}`);
    out.push(`- **Place / light:** ${s.environment.template} · ${s.lighting.preset}`);
    if (s.characters.length) out.push(`- **Characters:** ${s.characters.map((c) => `${c.cast} (${c.actions.map((a) => a.clip).join(' → ') || 'still'})`).join('; ')}`);
    if (s.props.length) out.push(`- **Props:** ${s.props.map((p) => p.asset).join(', ')}`);
    if (Object.keys(s.tracks).length) out.push(`- **Animation:** ${Object.keys(s.tracks).join(', ')}`);
    out.push(
      `- **Sound:** ${[...s.audio.ambience, ...s.audio.sfx.map((x) => x.id)].join(', ') || '—'} · music ${s.audio.musicIntensity}${s.audio.musicCut !== undefined ? ` (cut at ${s.audio.musicCut}s)` : ''}`,
    );
    s.narration.forEach((n) => out.push(`- **VO:** "${n.text}"`));
    s.overlays.forEach((o) => out.push(`- **Graphic:** ${o.kind} "${o.text}"${o.sub ? ` / "${o.sub}"` : ''}`));
    out.push(`- **Out:** ${s.transitionOut.type}${s.transitionOut.duration ? ` ${s.transitionOut.duration}s` : ''}`, '');
  });
  return out.join('\n');
}
