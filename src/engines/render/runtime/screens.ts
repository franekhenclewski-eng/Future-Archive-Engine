/**
 * Instrument displays: phosphor oscilloscope, teletype terminal, countdown.
 * Each screen is a CanvasTexture redrawn per frame as a pure function of
 * (time, controls) — deterministic and cheap at 512px.
 */
import * as THREE from 'three';
import { fbm1, prng } from '../../../core/math.js';
import { palette } from '../../../core/style.js';
import { makeCanvas } from './textures.js';

export type ScreenKind = 'scope' | 'terminal' | 'spectrum' | 'radar' | 'map' | 'telemetry' | 'specimen' | 'starcam';
/** Flat-panel kinds render without CRT scanlines. */
const FLAT: ScreenKind[] = ['map', 'telemetry', 'specimen', 'starcam'];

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
  /** Replaces the terminal's default lines (per-location text, from environment params). */
  lines?: string[];
  /** Title shown on flat-panel displays. */
  title?: string;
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
  const TERMINAL_LINES = tx.lines ?? terminalLines(tx);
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

const AMBER = palette.sodiumAmber;

function frame(g: CanvasRenderingContext2D, w: number, h: number, bg: string) {
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);
}

/** Rotating radar sweep with persistent blips; the anomaly contact pulses with `signal`. */
function drawRadar(g: CanvasRenderingContext2D, w: number, h: number, s: ScreenState) {
  frame(g, w, h, '#020603');
  if (s.activity <= 0.01) return;
  const cx = w / 2;
  const cy = h / 2;
  const R = Math.min(w, h) * 0.45;
  g.strokeStyle = PHOSPHOR;
  g.globalAlpha = 0.3 * s.activity;
  g.lineWidth = 1.5;
  for (let k = 1; k <= 4; k++) {
    g.beginPath();
    g.arc(cx, cy, (R * k) / 4, 0, Math.PI * 2);
    g.stroke();
  }
  g.beginPath();
  g.moveTo(cx - R, cy);
  g.lineTo(cx + R, cy);
  g.moveTo(cx, cy - R);
  g.lineTo(cx, cy + R);
  g.stroke();
  const a = s.t * 1.6;
  for (let k = 0; k < 24; k++) {
    g.globalAlpha = (0.35 * (1 - k / 24)) * s.activity;
    g.fillStyle = PHOSPHOR;
    g.beginPath();
    g.moveTo(cx, cy);
    g.arc(cx, cy, R, a - (k + 1) * 0.03, a - k * 0.03);
    g.fill();
  }
  const rand = prng(23);
  for (let i = 0; i < 9; i++) {
    const ba = rand() * Math.PI * 2;
    const br = (0.25 + rand() * 0.7) * R;
    const age = (((a - ba) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    g.globalAlpha = Math.max(0, 1 - age / 4) * s.activity;
    g.fillRect(cx + Math.cos(ba) * br - 3, cy + Math.sin(ba) * br - 3, 6, 6);
  }
  if (s.signal > 0.05) {
    const pulse = 0.5 + 0.5 * Math.sin(s.t * 6);
    g.globalAlpha = s.activity * s.signal;
    g.fillStyle = '#e8ffe0';
    g.beginPath();
    g.arc(cx + R * 0.32, cy - R * 0.41, 5 + pulse * 6 * s.signal, 0, Math.PI * 2);
    g.fill();
    g.font = '16px "JetBrains Mono", monospace';
    g.fillText('UNK 0.00 KT', cx + R * 0.32 + 14, cy - R * 0.41 - 8);
  }
  g.globalAlpha = 1;
}

/** Regional map with coastline, grid, tracks and a highlighted sector. */
function drawMap(g: CanvasRenderingContext2D, w: number, h: number, s: ScreenState, tx: ScreenText) {
  frame(g, w, h, '#05090c');
  if (s.activity <= 0.01) return;
  g.globalAlpha = 0.25 * s.activity;
  g.strokeStyle = '#7d9bc4';
  g.lineWidth = 1;
  for (let x = 0; x < w; x += w / 12) (g.beginPath(), g.moveTo(x, 0), g.lineTo(x, h), g.stroke());
  for (let y = 0; y < h; y += h / 8) (g.beginPath(), g.moveTo(0, y), g.lineTo(w, y), g.stroke());
  g.globalAlpha = 0.85 * s.activity;
  g.strokeStyle = PHOSPHOR;
  g.lineWidth = 2;
  g.beginPath();
  for (let x = 0; x <= w; x += 6) {
    const y = h * 0.62 + fbm1(x * 0.012, 4) * h * 0.25;
    if (x === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
  }
  g.stroke();
  // tracks
  g.setLineDash([6, 6]);
  g.strokeStyle = AMBER;
  for (let k = 0; k < 3; k++) {
    g.beginPath();
    g.moveTo(w * (0.1 + k * 0.2), h * 0.9);
    g.quadraticCurveTo(w * 0.5, h * (0.2 + k * 0.1), w * (0.7 + k * 0.08), h * 0.35);
    g.stroke();
  }
  g.setLineDash([]);
  const pulse = 0.5 + 0.5 * Math.sin(s.t * 3);
  g.strokeStyle = s.signal > 0.3 ? '#ff3b2f' : PHOSPHOR;
  g.globalAlpha = s.activity * (0.4 + 0.6 * pulse * Math.max(0.3, s.signal));
  g.strokeRect(w * 0.62, h * 0.22, w * 0.18, h * 0.2);
  g.globalAlpha = 0.9 * s.activity;
  g.fillStyle = PHOSPHOR;
  g.font = '18px "JetBrains Mono", monospace';
  g.fillText(tx.title ?? 'SECTOR 7 / LIVE', 14, 26);
  g.globalAlpha = 1;
}

/** Multi-channel telemetry: stacked strip charts with labels and values. */
function drawTelemetry(g: CanvasRenderingContext2D, w: number, h: number, s: ScreenState, tx: ScreenText) {
  frame(g, w, h, '#06090b');
  if (s.activity <= 0.01) return;
  const rows = 4;
  const labels = ['PRESS', 'TEMP', 'FLOW', 'SIG'];
  for (let r = 0; r < rows; r++) {
    const y0 = 34 + (r * (h - 44)) / rows;
    const rh = (h - 44) / rows - 8;
    g.globalAlpha = 0.18 * s.activity;
    g.fillStyle = '#7d9bc4';
    g.fillRect(70, y0, w - 84, rh);
    g.globalAlpha = 0.9 * s.activity;
    g.strokeStyle = r === 3 ? '#e8ffe0' : PHOSPHOR;
    g.lineWidth = 2;
    g.beginPath();
    for (let x = 0; x <= w - 84; x += 4) {
      const u = x / (w - 84);
      let v = fbm1(u * 6 + s.t * (0.6 + r * 0.2), r * 7) * 0.6;
      if (r === 3) v += Math.sin(u * 60 + s.t * 9) * Math.pow(Math.max(0, Math.sin(u * 9 - s.t * 2)), 6) * s.signal;
      const y = y0 + rh / 2 - v * rh * 0.45;
      if (x === 0) g.moveTo(70 + x, y);
      else g.lineTo(70 + x, y);
    }
    g.stroke();
    g.fillStyle = PHOSPHOR;
    g.font = '15px "JetBrains Mono", monospace';
    g.fillText(labels[r], 10, y0 + rh / 2 + 5);
  }
  g.fillStyle = AMBER;
  g.font = 'bold 16px "JetBrains Mono", monospace';
  g.fillText(tx.title ?? `${tx.station.toUpperCase()} TELEMETRY`, 10, 22);
  g.globalAlpha = 1;
}

/** Specimen monitor: cell-like blobs drifting, readouts; growth accelerates with signal. */
function drawSpecimen(g: CanvasRenderingContext2D, w: number, h: number, s: ScreenState, tx: ScreenText) {
  frame(g, w, h, '#050806');
  if (s.activity <= 0.01) return;
  const rand = prng(41);
  const n = 18 + Math.floor(s.signal * 30);
  for (let i = 0; i < n; i++) {
    const x = (rand() * w + Math.sin(s.t * 0.3 + i) * 12) % w;
    const y = 40 + rand() * (h - 80) + Math.cos(s.t * 0.25 + i * 2) * 10;
    const r = 6 + rand() * 18 * (1 + s.signal);
    g.globalAlpha = 0.5 * s.activity;
    g.strokeStyle = PHOSPHOR;
    g.lineWidth = 1.5;
    g.beginPath();
    g.ellipse(x, y, r, r * (0.7 + rand() * 0.3), rand() * 3, 0, Math.PI * 2);
    g.stroke();
    g.globalAlpha = 0.25 * s.activity;
    g.fillStyle = PHOSPHOR;
    g.beginPath();
    g.arc(x + r * 0.2, y, r * 0.25, 0, Math.PI * 2);
    g.fill();
  }
  g.globalAlpha = 0.9 * s.activity;
  g.fillStyle = PHOSPHOR;
  g.font = '16px "JetBrains Mono", monospace';
  g.fillText(tx.title ?? 'SAMPLE 04-B  x400', 12, 24);
  g.fillStyle = s.signal > 0.5 ? '#ff3b2f' : AMBER;
  g.fillText(`DIV RATE ${(1 + s.signal * 37).toFixed(1)}/h`, 12, h - 14);
  g.globalAlpha = 1;
}

/** Telescope guide camera: star field, crosshair, a drifting object that should not be there. */
function drawStarcam(g: CanvasRenderingContext2D, w: number, h: number, s: ScreenState, tx: ScreenText) {
  frame(g, w, h, '#010203');
  if (s.activity <= 0.01) return;
  const rand = prng(77);
  for (let i = 0; i < 160; i++) {
    const b = rand();
    g.globalAlpha = (0.25 + b * 0.75) * s.activity;
    g.fillStyle = '#dfe8ff';
    const sz = b > 0.95 ? 3 : b > 0.8 ? 2 : 1;
    g.fillRect(rand() * w, rand() * h, sz, sz);
  }
  g.globalAlpha = 0.6 * s.activity;
  g.strokeStyle = '#ff3b2f';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(w / 2 - 30, h / 2);
  g.lineTo(w / 2 + 30, h / 2);
  g.moveTo(w / 2, h / 2 - 30);
  g.lineTo(w / 2, h / 2 + 30);
  g.stroke();
  g.strokeRect(w / 2 - 50, h / 2 - 50, 100, 100);
  if (s.signal > 0.02) {
    const x = w / 2 + Math.sin(s.t * 0.2) * 20;
    const y = h / 2 + Math.cos(s.t * 0.17) * 14;
    const grad = g.createRadialGradient(x, y, 0, x, y, 26);
    grad.addColorStop(0, `rgba(240,240,255,${0.95 * s.signal})`);
    grad.addColorStop(1, 'rgba(240,240,255,0)');
    g.globalAlpha = s.activity;
    g.fillStyle = grad;
    g.fillRect(x - 30, y - 30, 60, 60);
  }
  g.globalAlpha = 0.85 * s.activity;
  g.fillStyle = '#ff6a5c';
  g.font = '15px "JetBrains Mono", monospace';
  g.fillText(tx.title ?? 'GUIDE CAM  RA 17h42m  DEC -28°', 10, 20);
  g.fillText(`EXP 30s  FRAME ${String(1200 + Math.floor(s.t * 2)).padStart(5, '0')}`, 10, h - 10);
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
    else if (kind === 'radar') drawRadar(g, w, h, s);
    else if (kind === 'map') drawMap(g, w, h, s, text);
    else if (kind === 'telemetry') drawTelemetry(g, w, h, s, text);
    else if (kind === 'specimen') drawSpecimen(g, w, h, s, text);
    else if (kind === 'starcam') drawStarcam(g, w, h, s, text);
    else drawSpectrum(g, w, h, s);
    // CRT scanlines (flat panels get a faint pixel grid instead)
    g.fillStyle = FLAT.includes(kind) ? 'rgba(0,0,0,0.08)' : 'rgba(0,0,0,0.22)';
    for (let y = 0; y < h; y += FLAT.includes(kind) ? 2 : 3) g.fillRect(0, y, w, 1);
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
