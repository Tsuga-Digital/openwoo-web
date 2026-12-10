import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import {
  normalizeManualTracking,
  normalizePrice,
  normalizeStoreUrl,
  parseConnectionQR,
  parseTrackingBarcode,
} from '../js/parser.js';
import { OpenWooClient, StoreRegistry } from '../js/api.js';
import { CameraScanner, scanTrackingImage } from '../js/scanner.js';
import {
  interpolate,
  languageDirection,
  languageRegions,
  languages,
  locale,
  preferredLanguage,
  selectLanguage,
  setLanguage,
  translateDocument,
} from '../js/i18n.js';

test('normalizeStoreUrl enforces HTTPS, strips API suffixes, and rejects invalid URLs', () => {
  assert.equal(normalizeStoreUrl('https://shop.example.com/store/wp-json/wc/v3/'), 'https://shop.example.com/store');
  assert.equal(normalizeStoreUrl('https://shop.example.com/wp-json/openwoo/v1'), 'https://shop.example.com');
  assert.equal(normalizeStoreUrl('http://localhost:8080/'), 'http://localhost:8080');
  assert.throws(() => normalizeStoreUrl('http://shop.example.com'));
  assert.throws(() => normalizeStoreUrl('https://user:pass@shop.example.com'));
  assert.throws(() => normalizeStoreUrl('https://shop.example.com?ck=123'));
});

test('parseConnectionQR parses canonical and alias payloads', () => {
  const canonical = parseConnectionQR(JSON.stringify({
    url: 'https://shop.example.com/',
    ck: 'ck_test',
    cs: 'cs_test',
    name: 'Épicerie 麥店',
  }));
  assert.deepEqual(canonical, {
    siteUrl: 'https://shop.example.com',
    consumerKey: 'ck_test',
    consumerSecret: 'cs_test',
    name: 'Épicerie 麥店',
  });

  const alias = parseConnectionQR(JSON.stringify({
    site_url: 'https://shop.example.com/sub',
    consumer_key: 'ck_abc',
    consumer_secret: 'cs_xyz',
  }));
  assert.equal(alias.siteUrl, 'https://shop.example.com/sub');
  assert.equal(alias.consumerKey, 'ck_abc');
  assert.throws(() => parseConnectionQR('{"url":"https://shop.example.com"}'));
});

test('closing QR during camera startup releases the stream before the next scan', async (context) => {
  const events = [];
  const callbacks = [];
  let finishFirstStart;
  let notifyFirstStart;
  const firstStart = new Promise((resolve) => { finishFirstStart = resolve; });
  const firstStarted = new Promise((resolve) => { notifyFirstStart = resolve; });
  class FakeScanner {
    start(_camera, _config, onDecode) {
      callbacks.push(onDecode);
      this.index = callbacks.length;
      events.push(`start ${this.index}`);
      if (this.index === 1) {
        notifyFirstStart();
        return firstStart;
      }
      return Promise.resolve();
    }

    async stop() { events.push(`stop ${this.index}`); }

    clear() { events.push(`clear ${this.index}`); }
  }

  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { Html5Qrcode: FakeScanner, Html5QrcodeSupportedFormats: { QR_CODE: 0 } },
  });
  const scanner = new CameraScanner('qr-reader');
  context.mock.method(scanner, 'playBeep', () => {});
  const collect = (text) => events.push(text);
  try {
    const first = scanner.start({ mode: 'qr', onDecode: collect });
    await firstStarted;
    const closing = scanner.stop();
    const second = scanner.start({ mode: 'qr', onDecode: collect });
    callbacks[0]('stale decode');
    assert.deepEqual(events, ['start 1']);
    finishFirstStart();
    await Promise.all([first, closing, second]);
    callbacks[0]('stale decode');
    callbacks[1]('current decode');
    await scanner.stop();
    assert.deepEqual(events, ['start 1', 'stop 1', 'clear 1', 'start 2', 'current decode', 'stop 2', 'clear 2']);
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('the shipping scan guide fits the compact preview and the decoder preserves camera pixels', async () => {
  let config;
  class FakeScanner {
    start(_camera, cameraConfig) { config = cameraConfig; }
    stop() {}
    clear() {}
  }
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { Html5Qrcode: FakeScanner, Html5QrcodeSupportedFormats: {} },
  });
  const camera = new CameraScanner('barcode-reader');
  try {
    await camera.start({ mode: 'barcode', previewHeight: 120 });
    assert.deepEqual(config.qrbox(320, 480), { width: 294, height: 104 });
    assert.deepEqual(config.qrbox(320, 120), { width: 294, height: 90 });
    assert.equal(config.scanCanvasWidth, 1920);
    assert.deepEqual(config.videoConstraints.width, { ideal: 1920 });
    await camera.start({ mode: 'qr' });
    assert.deepEqual(config.qrbox, { width: 230, height: 230 });
    assert.equal(config.scanCanvasWidth, undefined);
  } finally {
    await camera.stop();
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }

  const code = readFileSync(new URL('../js/vendor/html5-qrcode.min.js', import.meta.url), 'utf8');
  const browser = { document: { getElementById: () => ({}) }, setTimeout: () => {} };
  browser.window = browser;
  runInNewContext(code, browser);

  const scanner = new browser.Html5Qrcode('barcode-reader');
  const surface = { videoWidth: 1280, videoHeight: 960, clientWidth: 320, clientHeight: 240 };
  const frames = [];
  const transforms = [];
  scanner.shouldScan = true;
  scanner.renderedCamera = { getSurface: () => surface };
  scanner.qrRegion = { x: 20, y: 70, width: 280, height: 100 };
  scanner.context = {
    canvas: { width: 280, height: 100 },
    drawImage: (...args) => frames.push(args),
    setTransform: (...args) => transforms.push(args),
  };
  scanner.scanContext = async () => true;

  scanner.foreverScan({ disableFlip: false }, () => {}, () => {});
  assert.deepEqual(scanner.context.canvas, { width: 960, height: 343 });
  assert.deepEqual(frames[0], [surface, 80, 280, 1120, 400, 0, 0, 960, 343]);
  assert.deepEqual(transforms[0], [1, 0, 0, 1, 0, 0]);

  surface.videoWidth = 320;
  surface.videoHeight = 240;
  scanner.foreverScan({ disableFlip: false }, () => {}, () => {});
  assert.deepEqual(scanner.context.canvas, { width: 280, height: 100 });
  assert.deepEqual(frames[1], [surface, 20, 70, 280, 100, 0, 0, 280, 100]);

  surface.videoWidth = 1920;
  surface.videoHeight = 1080;
  surface.clientHeight = 180;
  scanner.qrRegion = { x: 0, y: 50, width: 320, height: 80 };
  scanner.foreverScan({ disableFlip: false, scanCanvasWidth: 1920 }, () => {}, () => {});
  assert.deepEqual(scanner.context.canvas, { width: 1920, height: 480 });
  assert.deepEqual(frames[2], [surface, 0, 300, 1920, 480, 0, 0, 1920, 480]);
});

test('image scanning searches beyond the central band of a shipping label', async () => {
  const code = readFileSync(new URL('../js/vendor/html5-qrcode.min.js', import.meta.url), 'utf8');
  const browser = { document: { getElementById: () => ({}) }, performance };
  browser.window = browser;
  runInNewContext(code, browser);
  const options = { formatsToSupport: [browser.Html5QrcodeSupportedFormats.CODE_128] };
  const widths = '211214 221132 112331 111323 131123 113141 221312 123221 222221 232121 221312 212222 231311 241112 212222 231131 212222 212222 112412 2331112';
  const width = 800;
  const height = 420;
  const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
  let x = 44;
  for (const pattern of widths.split(' ')) {
    Array.from(pattern, Number).forEach((modules, index) => {
      const end = x + modules * 3;
      if (index % 2 === 0) {
        for (let y = 48; y < 84; y++) {
          for (let column = x; column < end; column++) {
            const start = (y * width + column) * 4;
            pixels.fill(10, start, start + 3);
          }
        }
      }
      x = end;
    });
  }
  const canvas = { width, height, getContext: () => ({ getImageData: () => ({ data: pixels }) }) };
  const cameraDecoder = new browser.Html5Qrcode('reader', options);
  const imageDecoder = new browser.Html5Qrcode('reader', { ...options, tryHarder: true });
  await assert.rejects(() => cameraDecoder.qrcode.decodeRobustlyAsync(canvas));
  const result = await imageDecoder.qrcode.decodeRobustlyAsync(canvas);
  assert.deepEqual(parseTrackingBarcode(result.text), { trackingNumber: '7023210004178005', detectedCarrier: 'canada_post' });
});

test('scanning a selected image uses an isolated reader and cleans it up', async (context) => {
  const seen = [];
  const reader = { remove: () => seen.push('remove') };
  const file = {};
  class FakeScanner {
    constructor(id, options) {
      assert.equal(id, reader.id);
      assert.equal(options.tryHarder, true);
    }
    async scanFile(image, showImage) {
      assert.equal(image, file);
      assert.equal(showImage, false);
      throw new Error('unreadable');
    }
    clear() { seen.push('clear'); }
  }
  const window = { Html5Qrcode: FakeScanner, Html5QrcodeSupportedFormats: {} };
  const document = { createElement: () => reader, body: { append: () => seen.push('append') } };
  const previous = [Object.getOwnPropertyDescriptor(globalThis, 'window'), Object.getOwnPropertyDescriptor(globalThis, 'document')];
  Object.defineProperty(globalThis, 'window', { value: window, configurable: true });
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  context.after(() => {
    for (const [index, property] of ['window', 'document'].entries()) {
      if (previous[index]) Object.defineProperty(globalThis, property, previous[index]);
      else Reflect.deleteProperty(globalThis, property);
    }
  });
  await assert.rejects(() => scanTrackingImage(file), /unreadable/);
  assert.deepEqual(seen, ['append', 'clear', 'remove']);
});

test('parseTrackingBarcode extracts identifying fields and preserves ambiguous numbers for review', () => {
  assert.deepEqual(parseTrackingBarcode('  ca123456789ca  '), { trackingNumber: 'CA123456789CA', detectedCarrier: 'canada_post' });
  assert.deepEqual(parseTrackingBarcode('EE123456785MX'), { trackingNumber: 'EE123456785MX', detectedCarrier: 'correos_de_mexico' });
  assert.deepEqual(parseTrackingBarcode('EE123456785US'), { trackingNumber: 'EE123456785US', detectedCarrier: 'usps' });
  assert.deepEqual(parseTrackingBarcode('EE123456785GB'), { trackingNumber: 'EE123456785GB', detectedCarrier: 'other' });
  assert.deepEqual(parseTrackingBarcode('3KAB101702321000417800500000'), { trackingNumber: '7023210004178005', detectedCarrier: 'canada_post' });
  assert.deepEqual(parseTrackingBarcode(']C01JPZ861702321000115500900000'), { trackingNumber: '7023210001155009', detectedCarrier: 'canada_post' });
  assert.deepEqual(parseTrackingBarcode('2CBC010200841000000112303003'), { trackingNumber: '2008410000001123', detectedCarrier: 'canada_post' });
  assert.deepEqual(parseTrackingBarcode('420902109400111899223456789012'), { trackingNumber: '9400111899223456789012', detectedCarrier: 'usps' });
  assert.deepEqual(parseTrackingBarcode(']C1420902101234\x1d9400111899223456789012'), { trackingNumber: '9400111899223456789012', detectedCarrier: 'usps' });
  assert.deepEqual(parseTrackingBarcode('7321 3123 4567 8901'), { trackingNumber: '7321312345678901', detectedCarrier: 'canada_post' });
  assert.deepEqual(parseTrackingBarcode('1Z999AA10123456784'), { trackingNumber: '1Z999AA10123456784', detectedCarrier: 'ups' });
  for (const number of ['1234567890', '332147700261', '123456789012345', '9400111899223456789012', 'Trk-0123456',
    '3KAB10170232100041780050001']) {
    assert.deepEqual(parseTrackingBarcode(number), { trackingNumber: number, detectedCarrier: 'other' });
  }
  assert.equal(parseTrackingBarcode('https://example.com/1234567890'), null);
  assert.equal(parseTrackingBarcode('SHORT'), null);
  assert.equal(normalizeManualTracking('  TRK-123 456! '), 'TRK-123456');
});

test('OpenWooClient creates session without persisting consumer secret and sends Bearer token', async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/auth/session')) {
      return new Response(JSON.stringify({
        token: 'ow_session_token_value',
        expires_at: '2026-12-01T00:00:00Z',
        permissions: 'read_write',
        store: { name: 'Jewelry Test Store', currency: 'USD', currency_symbol: '$' },
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ orders: [], page: 1, total_pages: 1 }), { status: 200 });
  };

  const store = await OpenWooClient.createSession({
    siteUrl: 'https://shop.example.com',
    username: 'ck_live',
    secret: 'cs_supersecret',
    fetchImpl: mockFetch,
  });

  assert.equal(store.token, 'ow_session_token_value');
  assert.equal('consumerSecret' in store, false);
  assert.equal(JSON.stringify(store).includes('cs_supersecret'), false);

  const client = new OpenWooClient(store, { fetchImpl: mockFetch });
  await client.listOrders({ status: 'processing' });
  assert.equal(calls[1].init.headers.Authorization, 'Bearer ow_session_token_value');
  assert.ok(calls[1].url.includes('/wp-json/openwoo/v1/orders?'));
});

test('StoreRegistry isolates multiple stores and upsert matches by id or siteUrl', async () => {
  const mem = new Map();
  const storage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, v),
  };
  const reg = new StoreRegistry(storage);
  const a = { id: 'store_a', name: 'Store A', siteUrl: 'https://a.example.com', token: 't1', expiresAt: '2026-12-01T00:00:00Z' };
  const b = { id: 'store_b', name: 'Store B', siteUrl: 'https://b.example.com', token: 't2', expiresAt: '2026-12-01T00:00:00Z' };
  reg.upsert(a);
  reg.upsert(b);
  assert.equal(reg.list().length, 2);
  assert.equal(reg.active().id, b.id);

  // Updating by siteUrl should merge into the existing entry, not create a new one.
  const merged = reg.upsert({ id: 'new_session', name: 'Store B (renamed)', siteUrl: 'https://b.example.com', token: 't3' });
  assert.equal(reg.list().length, 2);
  assert.equal(merged.name, 'Store B (renamed)');
  assert.equal(merged.id, b.id);
  assert.equal(reg.expire(b.id, 't2'), false);
  assert.equal(reg.expire(b.id, 't3'), true);
  const reloaded = new StoreRegistry(storage);
  assert.equal(reloaded.active().token, null);
  assert.equal(reloaded.list()[0].token, 't1');

  reg.remove(b.id);
  assert.equal(reg.list().length, 1);
  assert.equal(reg.active().id, a.id);
});

test('switching stores ignores dashboard data and 401 responses from the previous store', async () => {
  const registry = new StoreRegistry(null);
  const first = registry.upsert({ id: 'a', name: 'Shop A', siteUrl: 'https://a.example', token: 'token_a' });
  const second = registry.upsert({ id: 'b', name: 'Shop B', siteUrl: 'https://b.example', token: 'token_b' });
  const requests = [];
  const orderRequests = [];
  class Client {
    constructor(store, { onUnauthorized }) {
      this.store = store;
      this.onUnauthorized = onUnauthorized;
    }

    dashboard() {
      return new Promise((resolve, reject) => requests.push({ client: this, resolve, reject }));
    }

    async listOrders(filters) {
      orderRequests.push({ store: this.store.id, ...filters });
      return { orders: [], available_statuses: [{ status: 'awaiting-print', label: 'Awaiting print queue' }] };
    }
  }
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) {
      const classes = new Set();
      elements.set(id, {
        classList: {
          add: (value) => classes.add(value),
          remove: (value) => classes.delete(value),
          contains: (value) => classes.has(value),
          toggle: (value, enabled) => enabled ? classes.add(value) : classes.delete(value),
        },
        querySelectorAll: () => [],
        replaceChildren(...options) { this.options = options; },
      });
    }
    return elements.get(id);
  }
  const source = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const { activateStore, switchTab, openOrdersWithStatus } = runInNewContext(
    source.slice(source.indexOf('const statusKeys'), source.lastIndexOf('init();')) + '\n({ activateStore, switchTab, openOrdersWithStatus });',
    {
      StoreRegistry: function () { return registry; },
      OpenWooClient: Client,
      CameraScanner: class {},
      Option: function (label, value) { Object.assign(this, { label, value }); },
      document: { getElementById: element, querySelectorAll: () => [] },
      t: (key) => key,
      locale: () => 'en',
      escapeHtml: (value) => value,
      formatCurrency: (value) => String(value),
    },
  );

  registry.select(first.id);
  activateStore(first);
  registry.select(second.id);
  activateStore(second);
  requests[1].resolve({ gross_sales: 123 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(element('kpi-sales').textContent, '123');
  requests[0].resolve({ gross_sales: 999 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(element('kpi-sales').textContent, '123');

  openOrdersWithStatus('awaiting-print');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(orderRequests, [{ store: second.id, page: 1, perPage: 20, status: 'awaiting-print', search: '' }]);
  assert.equal(element('orders-status-filter').value, 'awaiting-print');
  assert.ok(element('orders-status-filter').options.some(({ label }) => label === 'Awaiting print queue'));

  requests[0].client.onUnauthorized();
  assert.equal(registry.list()[0].token, null);
  assert.equal(registry.active().token, 'token_b');
  assert.equal(element('topbar-store-name').textContent, 'Shop B');
  assert.equal(element('view-connect').classList.contains('hidden'), true);

  registry.select(first.id);
  activateStore(registry.active());
  assert.equal(element('connect-url').value, first.siteUrl);
  assert.equal(element('topbar-switch-btn').classList.contains('hidden'), false);
  switchTab('settings');
  assert.equal(element('tab-settings').classList.contains('hidden'), false);
  assert.match(element('settings-stores-list').innerHTML, /data-select-store="b"/);
});

test('every shipped language covers the English interface and preserves interpolation fields', () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const source = JSON.parse(read('../js/locales/en.json'));
  const shell = runInNewContext(`${read('../sw.js')}\nSHELL_ASSETS;`, { URL, self: { location: { origin: 'https://openwoo.example' }, addEventListener() {} } });
  const markup = read('../app/index.html');
  const app = read('../js/app.js');
  const placeholders = (message) => [...message.matchAll(/\{[A-Za-z]+\}/g)].map(([field]) => field).sort();

  assert.deepEqual(Object.keys(languageRegions).sort(), Object.keys(languages).sort());
  for (const language of Object.keys(languages)) {
    assert.match(languageRegions[language], /^[A-Z]{2}$/, language);
    const catalog = JSON.parse(read(`../js/locales/${language}.json`));
    assert.deepEqual(Object.keys(catalog).sort(), Object.keys(source).sort(), language);
    assert.ok(shell.includes(`./js/locales/${language}.json`), `${language} is precached`);
    for (const [key, message] of Object.entries(catalog)) {
      assert.ok(typeof message === 'string' && message.trim(), `${language}.${key}`);
      assert.deepEqual(placeholders(message), placeholders(source[key]), `${language}.${key}`);
    }
  }

  for (const [, key] of markup.matchAll(/data-i18n(?:-label|-placeholder)?="([^"]+)"/g)) {
    assert.ok(Object.hasOwn(source, key), `HTML references ${key}`);
  }
  for (const [, key] of app.matchAll(/\b(?:t|html)\('([a-zA-Z0-9]+)'/g)) {
    assert.ok(Object.hasOwn(source, key), `JavaScript references ${key}`);
  }
});

test('locale matching distinguishes Chinese scripts and identifies RTL languages', () => {
  assert.equal(selectLanguage(['he-IL', 'zh-TW']), 'zh-Hant');
  assert.equal(selectLanguage(['zh-CN']), 'zh-Hans');
  assert.equal(selectLanguage(['zh-Hant-CN']), 'zh-Hant');
  assert.equal(selectLanguage(['pt-BR']), 'pt');
  assert.equal(selectLanguage(['vn', 'en-GB']), 'en');
  assert.equal(selectLanguage(['vi-VN']), 'vi');
  assert.equal(languageDirection('ar'), 'rtl');
  assert.equal(languageDirection('fa'), 'rtl');
  assert.equal(languageDirection('bn'), 'ltr');
  assert.equal(interpolate('Items: {count}', { count: 2 }), 'Items: 2');
});

test('locale matching covers the new European, East African and Southeast Asian catalogs', () => {
  const browserLanguages = {
    'cs-CZ': 'cs', 'ro-RO': 'ro', 'ro-MD': 'ro', 'fa-IR': 'fa', 'hi-IN': 'hi', 'it-IT': 'it', 'uk-UA': 'uk',
    'de-AT': 'de', 'id-ID': 'id', 'tr-TR': 'tr', 'sw-KE': 'sw', 'nl-BE': 'nl', 'pl-PL': 'pl', 'sv-FI': 'sv',
    'da-DK': 'da', 'nb-NO': 'nb', 'no-NO': 'nb', 'fi-FI': 'fi', 'et-EE': 'et', 'lv-LV': 'lv', 'lt-LT': 'lt', 'ms-MY': 'ms',
  };
  for (const [browserLanguage, expected] of Object.entries(browserLanguages)) {
    assert.equal(selectLanguage([browserLanguage]), expected);
  }
});

test('prices accept the device decimal separator and digits while rejecting ambiguous grouped input', () => {
  assert.equal(normalizePrice('12,50', 'fr-FR'), '12.50');
  assert.equal(normalizePrice('۱۲٫۵۰', 'fa-IR'), '12.50');
  assert.equal(normalizePrice('१२.५०', 'hi-IN-u-nu-deva'), '12.50');
  assert.equal(normalizePrice(' 12.50 ', 'fr-FR'), '12.50');
  assert.equal(normalizePrice('', 'fr-FR'), '');
  assert.throws(() => normalizePrice('1.234,56', 'pt-BR'), { messageKey: 'invalidPrice' });
  assert.throws(() => normalizePrice('1 234,56', 'fr-FR'), { messageKey: 'invalidPrice' });
});

test('the language menu applies and persists explicit choices, then falls back to the device', async (context) => {
  const storage = new Map();
  context.mock.method(globalThis, 'fetch', async (url) => new Response(readFileSync(url, 'utf8')));
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { languages: ['ar-EG', 'en-GB'] } });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
  });
  try {
    const heading = { dataset: { i18n: 'dashboard' } };
    const document = {
      documentElement: {},
      querySelectorAll(selector) {
        return selector === '[data-i18n]' ? [heading] : [];
      },
    };

    assert.equal(await setLanguage('fr'), 'fr');
    assert.equal(preferredLanguage(), 'fr');
    translateDocument(document);
    assert.deepEqual(document.documentElement, { lang: 'fr', dir: 'ltr' });
    assert.equal(heading.textContent, 'Tableau de bord');

    assert.equal(await setLanguage(''), 'ar');
    assert.equal(preferredLanguage(), '');
    assert.equal(locale(), 'ar-EG');
    translateDocument(document);
    assert.deepEqual(document.documentElement, { lang: 'ar', dir: 'rtl' });
    assert.equal(heading.textContent, 'لوحة التحكم');
  } finally {
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else Reflect.deleteProperty(globalThis, 'navigator');
    if (previousLocalStorage) Object.defineProperty(globalThis, 'localStorage', previousLocalStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('the header code follows the effective language while both pickers preserve device mode', async () => {
  const choices = ['', 'cs', 'en'].map((languageChoice) => ({
    dataset: { languageChoice },
    setAttribute(key, value) { this[key] = value; },
  }));
  const elements = {
    'settings-language-select': {},
    'language-code': {},
    'language-options': { querySelectorAll: () => choices },
    'language-trigger': { setAttribute() {} },
    'view-connect': { classList: { contains: () => true } },
    'connect-submit-btn': {},
  };
  const source = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('function languageCode');
  const end = source.indexOf('function registerServiceWorker', start);
  const apply = runInNewContext(source.slice(start, end) + 'applyLanguage;', {
    $: (id) => elements[id],
    languages,
    languageRegions,
    setLanguage: async (preference) => preference || 'en',
    t: (key) => key,
    translateDocument() {},
  });
  await apply('cs');
  assert.equal(elements['settings-language-select'].value, 'cs');
  assert.equal(elements['language-code'].textContent, 'CZ');
  assert.deepEqual(choices.map((choice) => choice['aria-pressed']), ['false', 'true', 'false']);
  await apply('');
  assert.equal(elements['settings-language-select'].value, '');
  assert.equal(elements['language-code'].textContent, 'EN');
  assert.deepEqual(choices.map((choice) => choice['aria-pressed']), ['true', 'false', 'false']);
});

test('stock-only product edits do not resend prices', () => {
  const source = readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('function productChanges');
  const end = source.indexOf('async function loadCustomers', start);
  const changes = runInNewContext(source.slice(start, end) + 'productChanges;', {
    price: (value) => normalizePrice(value, 'cs-CZ'),
  });
  const payload = changes({ regular_price: '1.234', sale_price: '1.123', stock_quantity: 4 },
    { regular_price: '1.234', sale_price: '1.123', stock_quantity: 7 });
  assert.deepEqual({ ...payload }, { stock_quantity: 7 });
  const cleared = changes({ sale_price: '1.123' }, { sale_price: '' });
  assert.deepEqual({ ...cleared }, { sale_price: '' });
});

test('a malformed successful store response is treated as a failure', async () => {
  const client = new OpenWooClient({ siteUrl: 'https://shop.example', token: 'session' }, {
    fetchImpl: async () => new Response('<br>PHP notice\n{"orders_count":1}'),
  });
  await assert.rejects(client.dashboard(), /did not return valid JSON/);
});
