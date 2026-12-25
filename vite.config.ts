/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };

/** Legt die Dateien der Texterkennung in die App, damit sie offline und ohne CDN läuft. */
function ocrFiles(): Plugin {
  return {
    name: 'ocr-files',
    buildStart() {
      mkdirSync('public/ocr', { recursive: true });
      const files: Record<string, string> = {
        'worker.min.js': 'tesseract.js/dist/worker.min.js',
        'tesseract-core-simd-lstm.wasm.js': 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
        'deu.traineddata.gz': '@tesseract.js-data/deu/4.0.0_best_int/deu.traineddata.gz',
        'eng.traineddata.gz': '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
      };
      for (const [name, source] of Object.entries(files)) copyFileSync(`node_modules/${source}`, `public/ocr/${name}`);
    },
  };
}

/** Der Browser lässt keine Verbindung zu fremden Servern zu. Buchseiten bleiben auf dem Gerät. */
function contentSecurityPolicy(): Plugin {
  const policy = [
    "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:", "media-src 'self' blob:", "connect-src 'self' data: blob:", "worker-src 'self'",
    "object-src 'none'", "base-uri 'self'", "form-action 'none'",
  ].join('; ');
  return {
    name: 'content-security-policy',
    apply: 'build',
    transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' }],
  };
}

export default defineConfig({
  base: './',
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [
    ocrFiles(),
    react(),
    tailwindcss(),
    contentSecurityPolicy(),
    VitePWA({
      registerType: 'prompt',
      manifest: {
        id: './', name: 'E-Reader', short_name: 'E-Reader', lang: 'de-CH',
        description: 'Gedruckte Bücher fotografieren und als E-Book lesen',
        start_url: './', scope: './', display: 'standalone', orientation: 'any',
        background_color: '#ffffff', theme_color: '#ffffff',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,png,svg,gz}'],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  build: { target: 'safari17', chunkSizeWarningLimit: 700 },
  test: { include: ['tests/**/*.test.ts'] },
});
