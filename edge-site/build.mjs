import {build} from 'esbuild';
import {createHash} from 'node:crypto';
import {cp, mkdir, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
process.chdir(here);

const url = process.env.SUPABASE_URL;
const signupOpen = process.env.TALANT_SIGNUP_OPEN !== '0';
const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
if (!url || !key) throw new Error('Для сборки задайте SUPABASE_URL и SUPABASE_PUBLISHABLE_KEY (публичный ключ).');
if (!key.startsWith('sb_publishable_')) {
  let role;
  try { role = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()).role; } catch {}
  if (role !== 'anon') throw new Error('В браузер можно передавать только Supabase publishable или anon key.');
}

await rm('dist', {recursive: true, force: true});
await mkdir('dist/static', {recursive: true});
await cp('../static', 'dist/static', {recursive: true});
for (const app of ['students', 'jobs', 'skills']) {
  await cp(`../${app}/static/${app}`, `dist/static/${app}`, {recursive: true});
}
await cp('node_modules/pdfjs-dist/build/pdf.worker.min.mjs', 'dist/static/pdf.worker.min.mjs');
for (const file of ['_headers', '_routes.json', '_redirects', 'avatar-editor.css', 'jobs.css', 'profile-layout.css', 'student.css']) {
  await cp(file, 'dist/' + file);
}

// Byte-identical files share one browser cache entry across pages and releases.
// The original /static/ URLs remain usable by already-open versions of the app.
async function fingerprint(publicPath) {
  const data = await readFile('dist' + publicPath);
  const hash = createHash('sha256').update(data).digest('hex').slice(0, 16);
  const {name, ext} = path.parse(publicPath);
  const target = `/assets/${name}-${hash}${ext}`;
  await writeFile('dist' + target, data);
  return [publicPath, target];
}

await mkdir('dist/assets', {recursive: true});
const runtimeAssets = new Map(await Promise.all([
  '/static/pdf.worker.min.mjs', '/static/students/github_activity.js', '/static/students/resume-import.js',
].map(fingerprint)));

const result = await build({
  entryPoints: ['app.js', 'styles.css', 'home.css'],
  bundle: true, splitting: true, format: 'esm', target: 'es2022', minify: true, metafile: true,
  outdir: 'dist/assets', entryNames: '[name]-[hash]', chunkNames: 'chunk-[hash]', assetNames: '[name]-[hash]',
  external: ['/static/*'], // The shared Django styles reference files already copied to dist/static.
  loader: {'.ttf': 'file'},
  define: {
    __TN_PDF_WORKER__: JSON.stringify(runtimeAssets.get('/static/pdf.worker.min.mjs')),
    __TN_CALENDAR_SCRIPT__: JSON.stringify(runtimeAssets.get('/static/students/github_activity.js')),
    __TN_RESUME_DIALOG__: JSON.stringify(runtimeAssets.get('/static/students/resume-import.js')),
    __TN_SIGNUP_OPEN__: JSON.stringify(signupOpen),
    __TN_MAIL_READY__: JSON.stringify(process.env.TALANT_MAIL_READY !== '0'),
    __TN_URL__: JSON.stringify(url), __TN_KEY__: JSON.stringify(key),
  },
});

function entryUrl(entryPoint) {
  const [file] = Object.entries(result.metafile.outputs).find(([, output]) => output.entryPoint === entryPoint);
  return '/' + path.relative('dist', file);
}

const [template, cover, audiences, guide, join] = await Promise.all([
  readFile('index.html', 'utf8'),
  readFile('../jobs/templates/jobs/landing.html', 'utf8'),
  readFile('../jobs/templates/jobs/landing_audiences.html', 'utf8'),
  readFile('../jobs/templates/jobs/landing_guide.html', 'utf8'),
  readFile('../jobs/templates/jobs/landing_join.html', 'utf8'),
]);
const landingContext = {
  student_action: signupOpen ? 'Создать портфолио' : 'О регистрации студента',
};
const landing = (cover + audiences + guide + join).replace(/{{\s*(\w+)\s*}}/g, (_, name) => {
  if (!Object.hasOwn(landingContext, name)) throw new Error('Неизвестная переменная лендинга: ' + name);
  return landingContext[name];
});
const landingAssets = '<link rel="stylesheet" href="' + entryUrl('home.css') +
  '"><script defer src="/static/jobs/landing-motion.js"></script>';
const publicHtmlAsset = /\/static\/[\w./-]+\.(?:js|png|webp|svg|ico)\b/g;
const mascotModule = await readFile('../static/mascot.js', 'utf8');
const sourcePaths = new Set((template + landing + landingAssets + mascotModule).match(publicHtmlAsset));
const assetUrls = new Map(await Promise.all([...sourcePaths].map(fingerprint)));
// The private screens and the landing reuse the very same cached portraits.
await writeFile('dist/static/mascot.js', mascotModule.replace(publicHtmlAsset, value => assetUrls.get(value)));
function render(content, extraHead = '') {
  return template.replace('<!-- page content -->', content)
    .replace('PAGE_ATTRIBUTES', extraHead ? ' class="tn-landing-page"' : '')
    .replace('<!-- landing assets -->', extraHead)
    .replace('APP_MODULE', entryUrl('app.js'))
    .replace('APP_STYLES', entryUrl('styles.css'))
    .replace('<!-- signup action -->', signupOpen ? '<a href="/accounts/register/" class="tn-btn nav-signup">Регистрация</a>' : '')
    .replace('<!-- company navigation -->', signupOpen ? '<a href="/accounts/register/?role=company">Компаниям</a>' : '')
    .replace(publicHtmlAsset, value => assetUrls.get(value));
}

await mkdir('dist/shell', {recursive: true});
await Promise.all([
  writeFile('dist/index.html', render('<div data-guest-landing>' + landing + '</div>', landingAssets)),
  writeFile('dist/shell/index.html', render('<p role="status">Загрузка…</p>')),
]);
