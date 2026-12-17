import { build } from 'vite';
import { fileURLToPath } from 'node:url';

export async function buildAuthPage() {
  const result = await build({
    configFile: false, publicDir: false, envFile: false, logLevel: 'silent',
    define: {
      'process.env.NODE_ENV': '"production"', __REPPY_RELEASE__: '"qa"',
      'import.meta.env.VITE_PHONE_AUTH_ENABLED': '"true"',
      'import.meta.env.VITE_SUPABASE_URL': '"https://qa.invalid"',
      'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': '"fake"',
    },
    build: { write: false, lib: { entry: fileURLToPath(new URL('../../pages-app/src/main.tsx', import.meta.url)), formats: ['iife'], name: 'AuthQA' } },
  });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(output => 'output' in output ? output.output : []);
  const js = outputs.find(item => item.type === 'chunk' && item.isEntry);
  const css = outputs.find(item => item.type === 'asset' && item.fileName.endsWith('.css'));
  if (js?.type !== 'chunk' || css?.type !== 'asset') throw new Error('No test bundle');
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css.source}</style></head><body><div id="root"></div><script>${js.code.replaceAll('</script', '<\\/script')}</script></body></html>`;
}
