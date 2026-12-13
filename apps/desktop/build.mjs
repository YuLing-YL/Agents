import { build } from 'esbuild';

await Promise.all([
  build({
    entryPoints: ['src/main.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: 'dist/main.cjs',
    external: ['electron'],
  }),
  build({
    entryPoints: ['src/preload.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: 'dist/preload.cjs',
    external: ['electron'],
  }),
]);

console.log('[desktop] built dist/main.cjs and dist/preload.cjs');
