/**
 * Speech recognition (Whisper base.en, local CPU) used to *verify* narration:
 *   - QC: does the narration in the delivered mix say what the script says? (word error rate per line)
 *   - recorded takes: which part of a continuous recording belongs to which script line
 *
 * Whisper is never used to generate content. Numbers are normalised on both sides
 * ("1987" ≡ "nineteen eighty-seven") before comparing.
 */
import { MODELS, configureTransformers, readAudio16k } from './models.js';

type Asr = (audio: Float32Array, o?: Record<string, unknown>) => Promise<{ text: string }>;
let asr: Promise<Asr> | null = null;

async function load(): Promise<Asr> {
  await configureTransformers(MODELS.whisper);
  const { pipeline } = await import('@huggingface/transformers');
  return (await pipeline('automatic-speech-recognition', MODELS.whisper.repo, { dtype: MODELS.whisper.dtype, device: 'cpu' })) as unknown as Asr;
}

export async function transcribe(samples16k: Float32Array): Promise<string> {
  asr ??= load();
  const fn = await asr;
  if (samples16k.length < 1600) return '';
  const r = await fn(samples16k, { chunk_length_s: 30, stride_length_s: 5 });
  return r.text.trim();
}

/** Transcribe a time range of already-decoded 16 kHz audio. */
export async function transcribeRange(samples16k: Float32Array, start: number, end: number): Promise<string> {
  return transcribe(samples16k.subarray(Math.max(0, Math.floor(start * 16000)), Math.min(samples16k.length, Math.ceil(end * 16000))));
}

export async function transcribeFile(file: string, start?: number, end?: number): Promise<string> {
  const all = await readAudio16k(file);
  const s = start !== undefined ? Math.max(0, Math.floor(start * 16000)) : 0;
  const e = end !== undefined ? Math.min(all.length, Math.ceil(end * 16000)) : all.length;
  return transcribe(all.subarray(s, e));
}

// ------------------------------------------------------------------ text normalisation

const ONES = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function twoDigits(n: number): string[] {
  if (n < 20) return [ONES[n]];
  return n % 10 ? [TENS[Math.floor(n / 10)], ONES[n % 10]] : [TENS[Math.floor(n / 10)]];
}

/** Spell a number the way a narrator reads it (years as pairs). */
export function numberWords(n: number): string[] {
  if (n >= 2000 && n < 2010) return ['two', 'thousand', ...(n % 10 ? [ONES[n % 10]] : [])];
  if (n >= 1100 && n <= 2099 && n % 1000 >= 10) {
    const hi = Math.floor(n / 100);
    const lo = n % 100;
    return [...twoDigits(hi), ...(lo === 0 ? ['hundred'] : lo < 10 ? ['oh', ONES[lo]] : twoDigits(lo))];
  }
  if (n < 100) return twoDigits(n);
  if (n < 1000) return [ONES[Math.floor(n / 100)], 'hundred', ...(n % 100 ? twoDigits(n % 100) : [])];
  return String(n)
    .split('')
    .map((d) => ONES[Number(d)]);
}

export function normaliseWords(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/(\d+)%/g, '$1 percent')
    .replace(/[-–—/]/g, ' ')
    .replace(/[^a-z0-9\s']/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((w) => (/^\d+$/.test(w) ? numberWords(Number(w)) : [w.replace(/'s$/, 's').replace(/'/g, '')]))
    .map((w) => ({ oh: 'o', zero: 'o' })[w as 'oh'] ?? w);
}

/** Word error rate (Levenshtein over normalised words), 0 = identical. */
export function wordErrorRate(reference: string, hypothesis: string): number {
  const r = normaliseWords(reference);
  const h = normaliseWords(hypothesis);
  if (!r.length) return h.length ? 1 : 0;
  const d = Array.from({ length: r.length + 1 }, (_, i) => [i, ...new Array(h.length).fill(0)]);
  for (let j = 1; j <= h.length; j++) d[0][j] = j;
  for (let i = 1; i <= r.length; i++) for (let j = 1; j <= h.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
  return d[r.length][h.length] / r.length;
}

/** 0..1 similarity of two texts (1 − WER, clamped). */
export const textSimilarity = (a: string, b: string) => Math.max(0, 1 - wordErrorRate(a, b));
