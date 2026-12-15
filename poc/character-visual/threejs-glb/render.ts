/**
 * Renders the Blender-built benchmark character (GLB) with Three.js in headless Chromium/SwiftShader — the same
 * mesh as the Cycles render, so the comparison separates renderer limits from asset limits.
 * Usage: npx tsx poc/character-visual/threejs-glb/render.ts <glb under repo> <out.png> [scale]
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { CHROMIUM_ARGS } from '../../../src/engines/render/host/render-shot.js';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const [glb, out, scale = '1'] = process.argv.slice(2);
const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.glb': 'model/gltf-binary' };
const server = http.createServer((req, res) => {
  let decoded: string;
  try {
    decoded = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname);
  } catch {
    return void res.writeHead(400).end();
  }
  const f = path.resolve(root, `.${decoded}`);
  const rel = path.relative(root, f);
  if (rel === '' || rel.startsWith(`..${path.sep}`) || rel === '..' || path.isAbsolute(rel) || !fs.existsSync(f)) return void res.writeHead(404).end();
  res.writeHead(200, { 'content-type': types[path.extname(f)] ?? 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const port = (server.address() as { port: number }).port;
const w = Math.round(1080 * Number(scale));
const h = Math.round(1920 * Number(scale));
const browser = await chromium.launch({ args: CHROMIUM_ARGS });
const page = await browser.newPage({ viewport: { width: w, height: h } });
page.on('console', (m) => console.log('[page]', m.text()));
await page.goto(`http://127.0.0.1:${port}/poc/character-visual/threejs-glb/page.html?w=${w}&h=${h}&glb=/${glb}`);
await page.waitForFunction(() => (window as unknown as { __done?: boolean }).__done, undefined, { timeout: 300_000 });
const err = await page.evaluate(() => (window as unknown as { __error?: string }).__error);
if (err) throw new Error(err);
const ms = await page.evaluate(() => (window as unknown as { __renderMs: number }).__renderMs);
const steady = await page.evaluate(() => (window as unknown as { __steadyMs: number }).__steadyMs);
await page.locator('canvas').screenshot({ path: out });
console.log(`rendered ${out} (${w}×${h}) in ${ms.toFixed(0)} ms (first frame, includes shader compile); steady ${steady.toFixed(0)} ms/frame`);
await browser.close();
server.close();
