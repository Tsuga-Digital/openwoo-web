import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderSiteHeader } from './site-header.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

const INCLUDE = ['index.html', 'app', 'about', 'setup', 'privacy', 'support', 'robots.txt', 'sitemap.xml', 'manifest.json', 'sw.js', 'css', 'js', 'icons'];

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });

for (const entry of INCLUDE) {
  const src = path.join(rootDir, entry);
  const dst = path.join(distDir, entry);
  fs.cpSync(src, dst, { recursive: true });
}

for (const page of ['/', '/about', '/setup', '/privacy', '/support']) {
  const file = path.join(distDir, page, 'index.html');
  fs.writeFileSync(file, renderSiteHeader(fs.readFileSync(file, 'utf8'), page));
}

function publicSetting(name, pattern) {
  const value = (process.env[name] || '').trim();
  if (value && !pattern.test(value)) throw new Error(`Invalid ${name}`);
  return value;
}

// The public listing URL enables the native download on release builds.
const appStoreUrl = publicSetting('OPENWOO_APP_STORE_URL',
  /^https:\/\/apps\.apple\.com\/(?:[a-z]{2}\/)?app\/(?:[a-z0-9%._~-]+\/)?id[1-9]\d*$/i);
const homepage = path.join(distDir, 'index.html');
const homeMarkup = fs.readFileSync(homepage, 'utf8');
fs.writeFileSync(homepage, homeMarkup.replace(
  /<template id="app-store-promotion">([\s\S]*?)<\/template>/,
  (_, promotion) => appStoreUrl ? promotion.trim().replace('{{APP_STORE_URL}}', appStoreUrl) : '',
));

const analytics = {
  posthog: publicSetting('OPENWOO_POSTHOG_TOKEN', /^phc_[a-zA-Z0-9_]+$/),
  region: publicSetting('OPENWOO_POSTHOG_REGION', /^(us|eu)$/) || 'us',
  clarity: publicSetting('OPENWOO_CLARITY_ID', /^[a-z0-9]+$/),
  ga4: publicSetting('OPENWOO_GA4_ID', /^G-[A-Z0-9]+$/),
  gtm: publicSetting('OPENWOO_GTM_ID', /^GTM-[A-Z0-9]+$/),
};
fs.writeFileSync(path.join(distDir, 'js/analytics-config.js'),
  `export default ${JSON.stringify(analytics)};\n`);

// A change to any shipped asset must invalidate installed service-worker caches.
const { version } = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const release = createHash('sha256').update(version + '\0');
const files = fs.readdirSync(distDir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.relative(distDir, path.join(entry.parentPath, entry.name)))
  .sort();
for (const file of files) {
  release.update(file);
  release.update('\0');
  release.update(fs.readFileSync(path.join(distDir, file)));
  release.update('\0');
}

const build = { version, id: release.digest('hex').slice(0, 16) };
// A previous service worker can still control the first navigation to a new release.
// Give the whole JavaScript module graph a versioned path so an older worker
// cannot mix the updated app with a cached parser, decoder, or locale.
const scriptDir = `js/${build.id}`;
fs.cpSync(path.join(rootDir, 'js'), path.join(distDir, scriptDir), { recursive: true });
fs.copyFileSync(path.join(distDir, 'js/analytics-config.js'), path.join(distDir, scriptDir, 'analytics-config.js'));
const appStyles = `css/styles.${build.id}.css`;
const siteStyles = `css/site.${build.id}.css`;
const workerPath = path.join(distDir, 'sw.js');
const worker = fs.readFileSync(workerPath, 'utf8');
fs.writeFileSync(workerPath, worker
  .replace('openwoo-shell-dev', `openwoo-shell-${build.id}`)
  .replaceAll('./js/', `./${scriptDir}/`)
  .replace("'./css/styles.css'", `'./css/styles.css', './${appStyles}'`)
  .replace("'./css/site.css'", `'./css/site.css', './${siteStyles}'`));

const appPath = path.join(distDir, 'js/app.js');
const app = fs.readFileSync(appPath, 'utf8');
const buildMarker = /\/\* @build-info \*\/ \{[^}]+\}/;
if (!buildMarker.test(app)) throw new Error('App build metadata marker is missing.');
const builtApp = app.replace(buildMarker, JSON.stringify(build));
fs.writeFileSync(appPath, builtApp);
fs.writeFileSync(path.join(distDir, scriptDir, 'app.js'), builtApp);
fs.copyFileSync(path.join(distDir, 'css/styles.css'), path.join(distDir, appStyles));
fs.copyFileSync(path.join(distDir, 'css/site.css'), path.join(distDir, siteStyles));

for (const page of ['index.html', 'app/index.html', 'about/index.html', 'setup/index.html', 'privacy/index.html', 'support/index.html']) {
  const appPage = path.join(distDir, page);
  const markup = fs.readFileSync(appPage, 'utf8');
  fs.writeFileSync(appPage, markup.replaceAll('src="/js/', `src="/${scriptDir}/`)
    .replace('/css/styles.css', `/${appStyles}`)
    .replace('/css/site.css', `/${siteStyles}`));
}
fs.writeFileSync(path.join(distDir, 'version.json'), JSON.stringify(build) + '\n');

console.log(`Built OpenWoo PWA static bundle to ${distDir}`);
