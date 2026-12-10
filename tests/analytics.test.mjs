import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const moduleSource = readFileSync(new URL('../js/analytics.js', import.meta.url), 'utf8')
  .replace("import config from './analytics-config.js';", '').replaceAll('export function', 'function');

function visit(path, { consent, privacyControl = false, referrer = '', gtm = '' } = {}) {
  const scripts = [], requests = [], listeners = new Map();
  const values = new Map();
  if (consent) values.set('openwoo_analytics_consent', consent);
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  const browser = {
    config: { posthog: 'phc_test', region: 'eu', ga4: 'G-TEST', clarity: 'test', gtm },
    URL, location: new URL(path, 'https://openwoo.example'), navigator: { globalPrivacyControl: privacyControl },
    localStorage: storage, sessionStorage: storage, crypto: { randomUUID: () => 'random-visit' },
    fetch: async (url, options) => { requests.push({ url, options }); },
    addEventListener: (name, cb) => listeners.set(name, cb),
    document: {
      cookie: '', referrer, querySelector: () => null,
      createElement: () => ({}), head: { append: script => scripts.push(script.src) },
    },
  };
  browser.window = browser;
  browser.location.reload = () => {};
  const api = runInNewContext(moduleSource + '\n;({ captureProductEvent, setChoice })', browser);
  return { api, browser, requests, scripts, storage, listeners };
}

test('analytics makes no provider requests before consent, after decline or under GPC', () => {
  for (const options of [{}, { consent: 'deny' }, { consent: 'allow', privacyControl: true }]) {
    const page = visit('/', { ...options, gtm: 'GTM-TEST' });
    page.api.captureProductEvent('connection_started');
    assert.equal(page.requests.length, 0);
    assert.equal(page.scripts.length, 0);
  }
});

test('opted-in public page loads GA4 and Clarity with advertising consent denied', () => {
  const page = visit('/about', { consent: 'allow' });
  assert.deepEqual(page.scripts, ['https://www.googletagmanager.com/gtag/js?id=G-TEST', 'https://www.clarity.ms/tag/test']);
  assert.equal(page.browser.dataLayer[0][2].ad_storage, 'denied');
  assert.equal(page.browser.clarity.q[0][1].ad_Storage, 'denied');
});

test('store, setup and decorated URLs never load the public-page tags', () => {
  for (const path of ['/app', '/app/', '/setup', '/#setup', '/?key=private', '/unknown']) {
    assert.deepEqual(visit(path, { consent: 'allow', gtm: 'GTM-TEST' }).scripts, [], path);
  }
  for (const referrer of ['https://shop.example', 'https://openwoo.example/wp-admin', 'https://openwoo.example/?key=private']) {
    assert.deepEqual(visit('/about', { consent: 'allow', referrer }).scripts, []);
  }
});

test('GTM starts after opt-in and replaces the direct GA4 loader', () => {
  const page = visit('/about', { consent: 'allow', gtm: 'GTM-TEST' });
  assert.deepEqual(page.scripts, ['https://www.googletagmanager.com/gtm.js?id=GTM-TEST', 'https://www.clarity.ms/tag/test']);
  const [consent, startup] = page.browser.dataLayer;
  assert.equal(consent[2].ad_storage, 'denied');
  assert.equal(consent[2].analytics_storage, 'granted');
  assert.equal(startup.event, 'gtm.js');
  assert.ok(startup['gtm.start'] > 0);
  page.api.setChoice('deny');
  assert.equal(page.browser.dataLayer.at(-1)[2].analytics_storage, 'denied');
});

test('product events use fixed fields, omit credentials and referrers, and stop on withdrawal', () => {
  const page = visit('/app?key=private', { consent: 'allow' });
  page.api.captureProductEvent('unknown_private');
  page.api.captureProductEvent('connection_failed', { store: 'private' });
  assert.equal(page.requests.length, 2);
  const { url, options } = page.requests[1];
  assert.equal(url, 'https://eu.i.posthog.com/i/v0/e/');
  assert.equal(options.referrerPolicy, 'no-referrer');
  assert.equal(options.credentials, 'omit');
  assert.deepEqual(JSON.parse(options.body), { api_key: 'phc_test', event: 'connection_failed',
    properties: { distinct_id: 'random-visit', platform: 'web', $process_person_profile: false, $geoip_disable: true } });
  page.api.setChoice('deny');
  page.api.captureProductEvent('connection_completed');
  assert.equal(page.requests.length, 2);
  assert.equal(page.storage.getItem('openwoo_analytics_visit'), null);
});
