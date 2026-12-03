/**
 * Instrument displays: phosphor oscilloscope, teletype terminal, countdown.
 * Each screen is a CanvasTexture redrawn per frame as a pure function of
 * (time, controls) — deterministic and cheap at 512px.
 */
import * as THREE from 'three';
import { fbm1, prng } from '../../core/math.js';
import { palette } from '../../core/style.js';
import { makeCanvas } from './textures.js';

export type ScreenKind = 'scope' | 'terminal' | 'spectrum';

export interface ScreenState {
  t: number;
  activity: number; // 0 = off/dim, 1 = live
  signal: number; // 0..1 amplitude of the anomaly signal
  countdown: number; // <0 hidden
  glitch: number;
}

export interface Screen {
  texture: THREE.CanvasTexture;
  material: THREE.MeshStandardMaterial;
  draw(s: ScreenState): void;
}

const PHOSPHOR = palette.phosphorGreen;

function scopeTrace(g: CanvasRenderingContext2D, w: number, h: number, s: ScreenState, seed: number) {
  const mid = h / 2;
  g.beginPath();
  for (let x = 0; x <= w; x += 2) {
    const u = x / w;
    const carrier = Math.sin(u * 22 + s.t * 7.0 + seed) * 0.08 * s.activity;
    // The anomaly signal: structured bursts — reads as "a message", not noise.
    const burstEnv = Math.pow(Math.max(0, Math.sin(u * Math.PI * 3 - s.t * 2.2)), 6);
    const msg = Math.sin(u * 140 + s.t * 30) * burstEnv * s.signal * 0.85;
    const noise = fbm1(u * 40 + s.t * 13, seed) * 0.05 * (0.3 + s.activity);
    const y = mid - (carrier + msg + noise) * h * 0.45;
    if (x === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
  }
  g.stroke();
}

function drawScope(g: CanvasRenderingContext2D, w: number, h: number, s: ScreenState) {
  g.fillStyle = '#020604';
  g.fillRect(0, 0, w, h);
  if (s.activity <= 0.01) return;
  g.globalAlpha = 0.28 * s.activity;
  g.strokeStyle = PHOSPHOR;
  g.lineWidth = 1;
  for (let i = 1; i < 10; i++) {
    g.beginPath();
    g.moveTo((i * w) / 10, 0);
    g.lineTo((i * w) / 10, h);
    g.stroke();
  }
  for (let i = 1; i < 8; i++) {
    g.beginPath();
    g.moveTo(0, (i * h) / 8);
    g.lineTo(w, (i * h) / 8);
    g.stroke();
  }
  g.globalAlpha = 1;
  // persistence: draw several decayed past traces
  for (let k = 3; k >= 0; k--) {
    g.globalAlpha = (k === 0 ? 1 : 0.18 / k) * s.activity;
    g.strokeStyle = PHOSPHOR;
    g.lineWidth = k === 0 ? 3 : 2;
    scopeTrace(g, w, h, { ...s, t: s.t - k * 0.035 }, 3);
  }
  g.globalAlpha = 1;
  g.font = '18px "JetBrains Mono", monospace';
  g.fillStyle = PHOSPHOR;
  g.globalAlpha = 0.85 * s.activity;
  g.fillText('CH7  2mV/div  5µs', 14, 26);
  g.fillText(s.signal > 0.3 ? 'TRIG ▲ EXT' : 'TRIG AUTO', w - 150, 26);
  g.globalAlpha = 1;
}

/** Story-specific text shown on instruments (from the environment's params). */
export interface ScreenText {
  station: string;
  originYear: string;
}

const terminalLines = (tx: ScreenText) => [
  `${tx.station.toUpperCase()} STN  SIGRCV 2.1`,
  '> RECEIVER ARRAY .... ONLINE',
  '> CH-07 CARRIER ..... LOCK',
  '> SOURCE BEARING .... 000.0',
  '> SOURCE ID ......... UNIT 7',
  '> TIMESTAMP CHECK ... FAIL',
  `> ORIGIN DATE ....... ${tx.originYear}`,
  '> DECODING .......... 41%',
];

function drawTerminal(g: CanvasRenderingContext2D, w: number, h: number, s: ScreenState, tx: ScreenText) {
  const TERMINAL_LINES = terminalLines(tx);
  g.fillStyle = '#030703';
  g.fillRect(0, 0, w, h);
  if (s.activity <= 0.01) return;
  g.fillStyle = PHOSPHOR;
  if (s.countdown >= 0) {
    g.globalAlpha = s.activity;
    g.font = 'bold 40px "JetBrains Mono", monospace';
    g.fillText('SEQUENCE', 26, 64);
    g.font = 'bold 170px "JetBrains Mono", monospace';
    const n = Math.max(0, Math.ceil(s.countdown));
    const blink = Math.sin(s.t * 18) > -0.3 ? 1 : 0.35;
    g.globalAlpha = s.activity * blink;
    g.fillText(String(n).padStart(2, '0'), 40, h * 0.72);
    g.globalAlpha = 1;
    return;
  }
  g.font = '22px "JetBrains Mono", monospace';
  const visible = Math.min(TERMINAL_LINES.length, Math.floor(2 + s.t * 2.2));
  for (let i = 0; i < visible; i++) {
    const line = TERMINAL_LINES[i];
    const fail = line.includes('FAIL') || line.includes('ORIGIN DATE');
    g.globalAlpha = s.activity * (fail ? 1 : 0.8);
    g.fillStyle = fail ? '#e8ffe0' : PHOSPHOR;
    g.fillText(line, 18, 40 + i * 34);
  }
  if (Math.floor(s.t * 2) % 2 === 0) g.fillRect(18, 40 + visible * 34 - 18, 14, 22);
  g.globalAlpha = 1;
}

function drawSpectrum(g: CanvasRenderingContext2D, w: number, h: number, s: ScreenState) {
  g.fillStyle = '#030604';
  g.fillRect(0, 0, w, h);
  if (s.activity <= 0.01) return;
  const bars = 48;
  const rand = prng(11);
  for (let i = 0; i < bars; i++) {
    const base = 0.1 + rand() * 0.2;
    const peak = Math.exp(-Math.pow((i - 31) / 2.2, 2)) * s.signal;
    const v = Math.min(1, (base + peak + Math.abs(fbm1(s.t * 6 + i, i)) * 0.15) * s.activity);
    g.fillStyle = peak > 0.3 ? '#e8ffe0' : PHOSPHOR;
    g.globalAlpha = 0.85;
    g.fillRect(8 + i * ((w - 16) / bars), h - 20 - v * (h - 50), (w - 16) / bars - 3, v * (h - 50));
  }
  g.globalAlpha = 1;
}

export function createScreen(kind: ScreenKind, size: [number, number] = [512, 384], text: ScreenText = { station: 'Meridian', originYear: '2031' }): Screen {
  const { c, g } = makeCanvas(size[0], size[1]);
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.MeshStandardMaterial({
    color: '#000000',
    emissive: '#ffffff',
    emissiveMap: texture,
    emissiveIntensity: 1.05,
    roughness: 0.25,
    metalness: 0,
  });
  const draw = (s: ScreenState) => {
    const w = c.width;
    const h = c.height;
    if (kind === 'scope') drawScope(g, w, h, s);
    else if (kind === 'terminal') drawTerminal(g, w, h, s, text);
    else drawSpectrum(g, w, h, s);
    // scanlines + interference
    g.fillStyle = 'rgba(0,0,0,0.22)';
    for (let y = 0; y < h; y += 3) g.fillRect(0, y, w, 1);
    if (s.glitch > 0.05) {
      const rand = prng(Math.floor(s.t * 30) + 5);
      for (let k = 0; k < 6 * s.glitch; k++) {
        const y = rand() * h;
        const hh = 4 + rand() * 20;
        g.drawImage(c, 0, y, w, hh, (rand() - 0.5) * 60 * s.glitch, y, w, hh);
      }
    }
    texture.needsUpdate = true;
  };
  draw({ t: 0, activity: 0, signal: 0, countdown: -1, glitch: 0 });
  return { texture, material, draw };
}
