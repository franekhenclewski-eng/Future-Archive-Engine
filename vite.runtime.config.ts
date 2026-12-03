import { defineConfig } from 'vite';
import { resolve } from 'node:path';

/**
 * Builds the browser-side 3D runtime (src/engines/render/runtime) into dist/runtime.
 * The bundle is loaded by headless Chromium during rendering; it is never
 * served publicly. Fonts are copied so canvas textures render with the same
 * typefaces the editor uses for captions.
 */
export default defineConfig({
  root: resolve(import.meta.dirname, 'src/engines/render/runtime'),
  publicDir: resolve(import.meta.dirname, 'assets/fonts'),
  base: './',
  logLevel: 'warn',
  build: {
    outDir: resolve(import.meta.dirname, 'dist/runtime'),
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 4096,
    reportCompressedSize: false,
  },
});
