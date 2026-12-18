import {spawnSync} from 'node:child_process';
import {cp, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(await readFile(path.join(here, 'wrangler.jsonc'), 'utf8'));
const project = process.env.TALANT_PAGES_PROJECT || config.name;
const url = new URL(process.env.SUPABASE_URL);
if (url.protocol !== 'https:' || url.origin !== process.env.SUPABASE_URL) {
  throw new Error('Для публикации задайте внешний HTTPS origin Supabase без завершающего слеша.');
}

// Build validates that the supplied key is public before it can enter any artifact.
await import('./build.mjs');
const staging = await mkdtemp(path.join(tmpdir(), 'talant-pages-'));
try {
  config.name = project;
  delete config.$schema;
  config.vars = {
    SUPABASE_URL: url.origin,
    SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY
  };
  await Promise.all([
    writeFile(path.join(staging, 'wrangler.jsonc'), JSON.stringify(config)),
    cp(path.join(here, 'dist'), path.join(staging, 'dist'), {recursive: true}),
    cp(path.join(here, 'functions'), path.join(staging, 'functions'), {recursive: true})
  ]);
  const cli = path.join(here, 'node_modules/wrangler/bin/wrangler.js');
  const run = spawnSync(process.execPath, [
    cli, 'pages', 'deploy', 'dist', '--project-name', project, '--branch', 'main'
  ], {cwd: staging, stdio: 'inherit'});
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
} finally {
  await rm(staging, {recursive: true, force: true});
}
