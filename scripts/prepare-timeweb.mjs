// The Timeweb branch contains static files and a dependency-free build adapter.
// Never package the checkout, .env files, or GitHub credentials.
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const out = process.argv[2] || 'work/timeweb';
const revision = process.env.GITHUB_SHA;
assert.match(revision ?? '', /^[a-f0-9]{40}$/);
const release = JSON.parse(await readFile('pages-dist/release.json', 'utf8'));
assert.equal(release.revision, revision);
assert.ok(release.release.startsWith(revision + '-'));
const worker = await readFile('pages-dist/sw.js', 'utf8');
assert.ok(worker.includes(release.release));
const html = await readFile('pages-dist/index.html', 'utf8');
const entry = html.match(/src="\.\/(assets\/index-[\w-]+\.js)"/)?.[1];
assert.ok(entry, 'No application entry point');
const code = await readFile(join('pages-dist', entry), 'utf8');
assert.ok(code.includes('https://jpsyweztxrhcuxezoeej.supabase.co') && code.includes('sb_publishable_'), 'Not a production build');

await mkdir(out, { recursive: true });
await mkdir(join(out, 'site')); // Refuse to mix assets from different builds.
await cp('pages-dist', join(out, 'site'), { recursive: true });
const meta = { name: 'reppy-timeweb', version: '1.0.0' };
const files = {
  'package.json': { ...meta, private: true, scripts: {
    'build:pages': `node -e "require('node:fs').cpSync('site','pages-dist',{recursive:true})"`,
  } },
  'package-lock.json': { ...meta, lockfileVersion: 3, requires: true, packages: { '': meta } },
};
for (const [file, contents] of Object.entries(files)) {
  await writeFile(join(out, file), JSON.stringify(contents, null, 2) + '\n');
}
