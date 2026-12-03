/** Clock text baked into sets, so screens and wall clocks agree with the story's timestamp. */

/** Parse "HH:MM" (a number or anything else falls back). */
export function parseClock(v: unknown, fallback: [number, number]): [number, number] {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v ?? '').trim());
  if (!m) return fallback;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? [h, min] : fallback;
}

/** The control-room clock display: UTC and local time (UTC−5), seconds fixed at :07. */
export function clockLines(v: unknown, localOffset = -5): [string, string] {
  const [h, m] = parseClock(v, [2, 14]);
  const pad = (n: number) => String(n).padStart(2, '0');
  const lh = (((h + localOffset) % 24) + 24) % 24;
  return [`UTC  ${pad(h)}:${pad(m)}:07`, `LOCAL ${pad(lh)}:${pad(m)}:07`];
}
