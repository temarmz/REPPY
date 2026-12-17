import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Connect } from 'vite';

const revision = process.env.GITHUB_SHA || execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const release = `${revision.slice(0, 40)}-${process.env.GITHUB_RUN_ID || 'local'}-${process.env.GITHUB_RUN_ATTEMPT || Date.now()}`;

// The extensionless Apple file must not fall through to the SPA on a missing build artifact.
function associationFile(root: string): Connect.NextHandleFunction {
  const path = '/.well-known/apple-app-site-association';
  return async (req, res, next) => {
    if (req.url?.split('?')[0] !== path) return next();
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    try {
      const body = await readFile(join(root, path));
      res.setHeader('Content-Type', 'application/json');
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') res.writeHead(404).end();
      else next(error);
    }
  };
}

export default defineConfig(({ command }) => ({
  define: { __REPPY_RELEASE__: JSON.stringify(release) },
  root: 'pages-app',
  // Development shares the repo's .env.local with ios/scripts/configure.py.
  // Release and E2E builds must not inherit a developer's preview project.
  envDir: command === 'serve' ? process.cwd() : undefined,
  publicDir: '../public',
  base: './',
  plugins: [react(), {
    name: 'apple-app-site-association',
    configureServer(server) {
      server.middlewares.use(associationFile(server.config.publicDir));
    },
    configurePreviewServer(server) {
      server.middlewares.use(associationFile(resolve(server.config.root, server.config.build.outDir)));
    },
  }, { name: 'release-manifest', enforce: 'post', generateBundle(_, bundle) {
    this.emitFile({ type: 'asset', fileName: 'release.json', source: JSON.stringify({ release, revision, builtAt: new Date().toISOString() }) });
    const files = [
      ...Object.keys(bundle).filter(file => /\.(js|css)$/.test(file)),
      'manifest.webmanifest', 'apple-touch-icon.png', 'favicon-32.png', 'favicon.svg', 'good-sm.png',
      'icon-192.png', 'icon-512.png', 'logo-full.png', 'logo-wordmark.png', 'logo.png',
      ...readdirSync('public/icons').filter(file => file.endsWith('.svg')).map(file => `icons/${file}`),
    ];
    const worker = readFileSync('pages-app/src/offline-worker.js', 'utf8');
    this.emitFile({ type: 'asset', fileName: 'sw.js', source:
      `const version = ${JSON.stringify(release)}, files = ${JSON.stringify(files)};\n${worker}` });
  } }],
  build: {
    outDir: '../pages-dist',
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'vendor',
              test: /node_modules[\\/]/,
            },
          ],
        },
      },
    },
  },
}));
