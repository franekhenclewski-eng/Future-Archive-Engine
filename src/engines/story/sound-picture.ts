/**
 * Sound ↔ picture consistency: rules for a soundtrack that contradicts what the shot shows. An off-screen source
 * is allowed (a teleprinter heard but not seen is fine); a contradiction is not — an alarm heard in a room whose
 * alarm lights are off, a detonation without a flash, a flash without a hit, footsteps on the wrong floor, wind
 * indoors. All findings are warnings for the human reviewer; QC's `av-measured` then checks the timing of the
 * flash/impact pairs in the real mix.
 */
import type { ProductionSpec, ShotSpec } from '../../core/schema.js';
import { sampleTrack } from '../../core/math.js';
import { environments } from '../render/index.js';
import type { Issue } from './text.js';

/** Event sounds that need their source in the picture, and how the picture shows it. */
export const SOUND_SOURCES: Record<string, { needs: string; shown: (shot: ShotSpec) => boolean }> = {
  alarm: { needs: 'alarm lights (an *.alarm track above 0, or an alert/anomaly preset)', shown: (s) => alarmShown(s) },
  klaxon: { needs: 'alarm lights (an *.alarm track above 0, or an alert/anomaly preset)', shown: (s) => alarmShown(s) },
  'impact-boom': { needs: 'a flash or shake (post.flash / post.shake)', shown: (s) => peak(s, 'post.flash') > 0 || peak(s, 'post.shake') > 0 },
  'whiteout-ring': { needs: 'a flash (post.flash)', shown: (s) => peak(s, 'post.flash') > 0 },
  'flashlight-click': {
    needs: 'a flashlight (held, a flashlight prop, or a torch/flashlight track)',
    shown: (s) => s.characters.some((c) => c.holding === 'flashlight') || s.props.some((p) => /flashlight/.test(p.asset)) || Object.keys(s.tracks).some((k) => /torch|flashlight/.test(k)),
  },
};

/** Sounds that answer a full flash on screen. */
export const FLASH_ANSWERS = ['impact-boom', 'whiteout-ring', 'sting', 'sub-drop', 'device-charge', 'thunder', 'steam-burst'];
const ALARM_SOUNDS = ['alarm', 'klaxon'];
const ALARM_PRESETS = ['alert', 'anomaly'];

function peak(shot: ShotSpec, key: string): number {
  const t = shot.tracks[key];
  if (!t?.length) return 0;
  let m = 0;
  for (let x = 0; x <= shot.duration; x += 1 / 30) m = Math.max(m, sampleTrack(t, x));
  return m;
}

/**
 * Does a full flash (≥ 0.6) start in this shot? A flash already full at the first frame that continues the previous
 * shot's flash (the whiteout carried over a cut) is not a new event — its sound is in the previous shot.
 */
export function flashOnset(shot: ShotSpec, prev?: ShotSpec): boolean {
  const t = shot.tracks['post.flash'];
  if (!t?.length) return false;
  const prevEnd = prev?.tracks['post.flash']?.length ? sampleTrack(prev.tracks['post.flash'], prev.duration) : 0;
  let below = prevEnd < 0.6;
  for (let x = 0; x <= shot.duration + 1e-9; x += 1 / 30) {
    const v = sampleTrack(t, x);
    if (v >= 0.6 && below) return true;
    below = v < 0.6;
  }
  return false;
}

function alarmShown(shot: ShotSpec): boolean {
  return ALARM_PRESETS.includes(shot.lighting.preset) || Object.keys(shot.tracks).some((k) => k.endsWith('.alarm') && peak(shot, k) > 0);
}

export function soundPictureIssues(spec: ProductionSpec): Issue[] {
  const out: Issue[] = [];
  const warn = (message: string, shot: string) => out.push({ severity: 'warning', shot, message });
  // ambiences that are the signature bed of a set of the other kind (interior room tone outdoors, wind indoors)
  const bedSpace = new Map<string, Set<string>>();
  for (const e of Object.values(environments)) for (const a of e.defaultAmbience) bedSpace.set(a, (bedSpace.get(a) ?? new Set()).add(e.space));

  spec.shots.forEach((shot, i) => {
    const env = environments[shot.environment.template];
    if (!env) return; // reported by the validator
    const S = shot.id;
    const cues = shot.audio.sfx.map((c) => c.id);

    // a bed of the other kind layered over the set's own (wind heard through the walls) is fine; only beds of the
    // other kind is a contradiction
    const foreign = shot.audio.ambience.filter((a) => bedSpace.get(a) && !bedSpace.get(a)!.has(env.space));
    const own = shot.audio.ambience.filter((a) => !bedSpace.get(a) || bedSpace.get(a)!.has(env.space));
    if (foreign.length && !own.length) warn(`ambience ${foreign.map((a) => `"${a}"`).join(', ')} is an ${env.space === 'interior' ? 'exterior' : 'interior'} bed, but ${env.id} is ${env.space}`, S);

    for (const id of cues) {
      const m = /^footstep-(\w+)$/.exec(id);
      if (m && m[1] !== env.footstepSurface) warn(`sfx "${id}" on a ${env.footstepSurface} floor (${env.id})`, S);
      const src = SOUND_SOURCES[id];
      if (src && !src.shown(shot)) warn(`sfx "${id}" has no source in the picture: needs ${src.needs}`, S);
    }

    // the reverse: a picture event that the soundtrack ignores
    if (flashOnset(shot, i > 0 ? spec.shots[i - 1] : undefined) && !cues.some((c) => FLASH_ANSWERS.includes(c)))
      warn(`a full flash on screen with no sound answering it (one of ${FLASH_ANSWERS.slice(0, 4).join(', ')}, …)`, S);
    const alarmTrack = Object.keys(shot.tracks).some((k) => k.endsWith('.alarm') && peak(shot, k) >= 0.5);
    const prevCues = i > 0 ? spec.shots[i - 1].audio.sfx.map((c) => c.id) : [];
    if (alarmTrack && ![...cues, ...prevCues].some((c) => ALARM_SOUNDS.includes(c))) warn('alarm lights on with no alarm sound in this or the previous shot', S);
    if (!shot.audio.footsteps && shot.characters.some((c) => c.framing !== 'offscreen' && c.actions.some((a) => a.clip === 'walk')))
      warn('a character walks in frame but footsteps are off (audio.footsteps: false)', S);
  });
  return out;
}
