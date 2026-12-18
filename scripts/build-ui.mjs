import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const result = await esbuild.build({
  entryPoints: [path.join(root, 'ui', 'app.ts')],
  bundle: true,
  minify: true,
  format: 'esm',
  write: false,
  target: ['es2020'],
});

const jsCode = result.outputFiles[0].text;
const template = await fs.readFile(path.join(root, 'ui', 'template.html'), 'utf8');
const finalHtml = template.replace('/*__BUNDLE__*/', () => jsCode);

await fs.mkdir(path.join(root, 'dist'), { recursive: true });
await fs.writeFile(path.join(root, 'dist', 'app.html'), finalHtml, 'utf8');
console.log(`Built dist/app.html (${finalHtml.length} bytes)`);
