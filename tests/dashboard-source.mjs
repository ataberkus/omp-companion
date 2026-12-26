// VM tests run a single script in a fresh simulated browser. The dashboard itself loads native modules directly.
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';

export const dashboardSource = buildSync({
  entryPoints: [fileURLToPath(new URL('../local-dist/app.js', import.meta.url))],
  bundle: true, write: false, platform: 'browser', format: 'iife', target: 'es2022',
}).outputFiles[0].text;
