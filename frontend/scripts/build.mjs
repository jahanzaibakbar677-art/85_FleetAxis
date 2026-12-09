// Builds dist/ (real API) and dist-mock/ (mock adapter) with esbuild.
// If esbuild or React are not installed locally, set ESBUILD_PATH and NODE_PATH to existing copies.
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const esbuild = require(process.env.ESBUILD_PATH || 'esbuild');
const nodePaths = (process.env.NODE_PATH || '').split(path.delimiter).filter(Boolean);
const wanted = process.argv[2] ? [process.argv[2]] : ['http', 'mock'];

for (const mode of wanted) {
  if (!['http', 'mock'].includes(mode)) throw new Error(`Unknown mode ${mode}`);
  const out = path.join(root, mode === 'mock' ? 'dist-mock' : 'dist');
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const result = await esbuild.build({
    absWorkingDir: root, entryPoints: [`src/main.${mode}.tsx`], outfile: path.join(out, 'app.js'), bundle: true, format: 'iife',
    target: 'es2022', jsx: 'automatic', minify: true, legalComments: 'eof', metafile: true, nodePaths,
    define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning',
  });
  const inputs = Object.keys(result.metafile.inputs);
  if (mode === 'http' && inputs.some((i) => i.includes('api/mock'))) throw new Error('Mock code leaked into the real-API build.');
  await copyFile(path.join(root, 'src/styles.css'), path.join(out, 'app.css'));
  await copyFile(path.join(root, 'index.html'), path.join(out, 'index.html'));
  await writeFile(path.join(out, 'BUILD_MODE.txt'), mode === 'mock' ? 'MOCK build: synthetic in-browser data, no backend.\n' : 'Real-API build: calls same-origin /api/v1.\n');
  const size = result.metafile.outputs[Object.keys(result.metafile.outputs)[0]].bytes;
  console.log(`built ${mode}: ${path.relative(root, out)}/app.js ${(size / 1024).toFixed(0)} KiB, ${inputs.length} inputs`);
}
