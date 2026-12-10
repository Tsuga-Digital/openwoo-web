/**
 * Pure parsing, validation, and formatting utilities for OpenWoo Webapp/PWA.
 */

function validationError(message, messageKey) {
  return Object.assign(new Error(message), { messageKey });
}

export function normalizeStoreUrl(raw) {
  const input = String(raw || '').trim();
  if (!input) throw validationError('Enter a store URL.', 'requireStoreUrl');

  let url;
  try {
    url = new URL(input);
  } catch {
    throw validationError('Enter a valid HTTPS store URL (e.g. https://shop.example.com).', 'invalidStoreUrl');
  }

  const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(isLocal && url.protocol === 'http:')) {
    throw validationError('Store URL must use HTTPS.', 'httpsRequired');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw validationError('Store URL must not contain credentials, query parameters, or fragments.', 'invalidStoreUrl');
  }

  let pathname = url.pathname.replace(/\/+$/, '');
  for (const suffix of ['/wp-json/wc/v3', '/wp-json/openwoo/v1', '/wp-json']) {
    if (pathname.toLowerCase().endsWith(suffix)) {
      pathname = pathname.slice(0, -suffix.length).replace(/\/+$/, '');
      break;
    }
  }

  return `${url.origin}${pathname}`;
}

export function parseConnectionQR(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > 16384) {
    throw validationError('Invalid connection JSON.', 'invalidPairing');
  }
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch {
    throw validationError('Connection payload is not valid JSON.', 'invalidPairing');
  }
  if (!obj || typeof obj !== 'object') {
    throw validationError('Connection payload must be a JSON object.', 'invalidPairing');
  }

  const rawUrl = obj.url ?? obj.site_url ?? obj.siteURL;
  const ck = String(obj.ck ?? obj.consumer_key ?? obj.consumerKey ?? '').trim();
  const cs = String(obj.cs ?? obj.consumer_secret ?? obj.consumerSecret ?? '').trim();
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';

  const siteUrl = normalizeStoreUrl(rawUrl);
  if (!ck || !cs) {
    throw validationError('Connection payload must include url, ck, and cs.', 'pairingFields');
  }
  if (ck.includes(':')) {
    throw validationError('Consumer key contains invalid characters.', 'invalidCredentials');
  }

  return { siteUrl, consumerKey: ck, consumerSecret: cs, name };
}

/**
 * Extract a normalized shipping tracking number from raw 1D/2D barcode scan text.
 * Unidentified tracking numbers are returned with carrier "other" for review.
 */
export function parseTrackingBarcode(raw) {
  if (!raw) return null;
  const candidate = String(raw).trim().replace(/\s+/g, '').replace(/^\]C[01]/i, '');
  const compact = candidate.toUpperCase();
  if (!compact) return null;

  // Canada Post domestic Code 128: service, routing, 16-digit PIN, delivery options.
  const canadaPost = compact.match(/^\d[A-Z]{3}\d{3}(\d{16})\d{5}$/);
  if (canadaPost) return { trackingNumber: canadaPost[1], detectedCarrier: 'canada_post' };

  const s10 = compact.match(/[A-Z]{2}\d{9}([A-Z]{2})/);
  if (s10) {
    const postalOperators = { CA: 'canada_post', US: 'usps', MX: 'correos_de_mexico' };
    return { trackingNumber: s10[0], detectedCarrier: postalOperators[s10[1]] ?? 'other' };
  }

  const ups = compact.match(/1Z[A-Z0-9]{16}/);
  if (ups) return { trackingNumber: ups[0], detectedCarrier: 'ups' };

  // USPS IMpb can include application identifier 420 and a ZIP or ZIP+4.
  const usps = compact.match(/^420(?:\d{9}|\d{5})\x1d?(9[2-5](?:\d{20}|\d{18}))$/);
  if (usps) return { trackingNumber: usps[1], detectedCarrier: 'usps' };

  if (/^\d{16}$/.test(compact)) return { trackingNumber: compact, detectedCarrier: 'canada_post' };
  if (/^(?=[A-Za-z0-9-]*[0-9])[A-Za-z0-9][A-Za-z0-9-]{6,62}[A-Za-z0-9]$/.test(candidate)) {
    return { trackingNumber: candidate, detectedCarrier: 'other' };
  }

  return null;
}

export function normalizeManualTracking(raw) {
  return String(raw || '').trim().replace(/[^A-Za-z0-9\-]/g, '').slice(0, 64);
}

export function normalizePrice(raw, locale) {
  let value = String(raw ?? '').trim();
  if (!value) return '';
  const digits = new Intl.NumberFormat(locale, { useGrouping: false });
  const separator = digits.formatToParts(1.5).find(({ type }) => type === 'decimal')?.value;
  for (let digit = 0; digit < 10; digit++) {
    const symbol = digits.format(digit);
    if (symbol !== String(digit)) value = value.replaceAll(symbol, String(digit));
  }
  if (separator && separator !== '.' && !value.includes('.')) {
    value = value.replace(separator, '.');
  }
  if (!/^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$/.test(value)) {
    throw validationError('Enter a valid price without grouping separators.', 'invalidPrice');
  }
  return value.startsWith('.') ? '0' + value : value;
}

export function formatCurrency(amount, currency = 'USD', locale) {
  const num = Number(amount || 0);
  if (Number.isNaN(num)) return `${currency} ${amount}`;
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency: currency || 'USD' }).format(num);
  } catch {
    return `${currency} ${num.toFixed(2)}`;
  }
}

export function formatDate(iso, locale) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
