import config from './analytics-config.js';

const choiceKey = 'openwoo_analytics_consent';
const visitorKey = 'openwoo_analytics_visit';
const publicPages = new Set(['/', '/about', '/support', '/privacy']);
const productEvents = new Set(['app_opened', 'connection_started', 'connection_completed', 'connection_failed', 'setup_opened', 'site_opened']);

function choice() {
  try { return localStorage.getItem(choiceKey); } catch { return null; }
}

function enabled() {
  return navigator.globalPrivacyControl !== true && choice() === 'allow';
}

// No event accepts arbitrary properties, URLs, form values, or API responses.
export function captureProductEvent(event) {
  if (!config.posthog || !productEvents.has(event) || !enabled()) return;
  try {
    let visit = sessionStorage.getItem(visitorKey);
    if (!visit) {
      visit = crypto.randomUUID();
      sessionStorage.setItem(visitorKey, visit);
    }
    const properties = { distinct_id: visit, platform: 'web', $process_person_profile: false, $geoip_disable: true };
    const body = JSON.stringify({ api_key: config.posthog, event, properties });
    void fetch(`https://${config.region}.i.posthog.com/i/v0/e/`, {
      method: 'POST', headers: { 'Content-Type': 'text/plain' }, body,
      credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: true,
    }).catch(() => {});
  } catch { /* Analytics is optional in restricted browsers. */ }
}

export function allowsPublicTags(address, referrer) {
  const url = new URL(address);
  const route = url.pathname.replace(/\/$/, '') || '/';
  if (!publicPages.has(route) || url.search || url.hash) return false;
  if (!referrer) return true;
  const from = new URL(referrer);
  if (from.search || from.hash) return false;
  if (from.origin === url.origin) {
    const previous = from.pathname.replace(/\/$/, '') || '/';
    return publicPages.has(previous) || previous === '/app' || previous === '/setup';
  }
  // These origins can refer visitors without revealing a merchant site.
  return from.pathname === '/' && new Set([
    'https://tsuga.digital', 'https://wordpress.org', 'https://www.google.com',
    'https://www.bing.com', 'https://duckduckgo.com', 'https://apps.apple.com',
  ]).has(from.origin);
}

function loadScript(src) {
  const script = document.createElement('script');
  script.async = true;
  script.referrerPolicy = 'no-referrer';
  script.src = src;
  document.head.append(script);
}

const adsDenied = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' };
function start() {
  const route = location.pathname.replace(/\/$/, '') || '/';
  if (route === '/app') captureProductEvent('app_opened');
  if (route === '/setup') captureProductEvent('setup_opened');
  if (route === '/') captureProductEvent('site_opened');
  if (!enabled() || !allowsPublicTags(location.href, document.referrer)) return;

  if (config.gtm || config.ga4) {
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    window.gtag('consent', 'default', { ...adsDenied, analytics_storage: 'granted' });
  }
  if (config.gtm) {
    window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
    loadScript('https://www.googletagmanager.com/gtm.js?id=' + config.gtm);
  } else if (config.ga4) {
    window.gtag('js', new Date());
    window.gtag('config', config.ga4, {
      cookie_domain: 'none', cookie_prefix: 'openwoo',
      allow_google_signals: false, allow_ad_personalization_signals: false,
      page_location: location.origin + route, page_referrer: document.referrer ? new URL(document.referrer).origin : '',
    });
    loadScript('https://www.googletagmanager.com/gtag/js?id=' + config.ga4);
  }
  if (config.clarity) {
    window.clarity = function () { (window.clarity.q ||= []).push(arguments); };
    window.clarity('consentv2', { ad_Storage: 'denied', analytics_Storage: 'granted' });
    loadScript('https://www.clarity.ms/tag/' + config.clarity);
  }
}

function stop() {
  if (config.ga4) window['ga-disable-' + config.ga4] = true;
  window.gtag?.('consent', 'update', { ...adsDenied, analytics_storage: 'denied' });
  window.clarity?.('consentv2', { ad_Storage: 'denied', analytics_Storage: 'denied' });
  try { sessionStorage.removeItem(visitorKey); } catch { /* Storage may be disabled. */ }
  for (const cookie of document.cookie.split(';')) {
    const name = cookie.split('=')[0].trim();
    if (name.startsWith('openwoo_ga')) document.cookie = name + '=; Path=/; Max-Age=0; SameSite=Lax';
  }
}

function setChoice(value) {
  try { localStorage.setItem(choiceKey, value); } catch { return; }
  if (value === 'deny') stop();
  location.reload();
}

function mount() {
  if (!(config.gtm || config.ga4 || config.clarity || config.posthog)) return;
  const current = choice();
  if (navigator.globalPrivacyControl === true) {
    stop();
    return;
  }
  const onPublicPage = publicPages.has(location.pathname.replace(/\/$/, '') || '/');
  const footer = onPublicPage && document.querySelector('.site-footer');
  if (footer && (!current || location.pathname.replace(/\/$/, '') === '/privacy')) {
    const panel = document.createElement('section');
    panel.className = 'site-width analytics-choice';
    panel.setAttribute('aria-label', 'Optional analytics');
    panel.innerHTML = '<h2>Optional analytics</h2><p>Share usage counts with PostHog and Google Analytics and allow Microsoft Clarity to record interactions on public information pages. You can change your choice in the <a class="text-link" href="/privacy">privacy policy</a>.</p><div class="row"><button class="btn" type="button" value="allow">Allow analytics</button><button class="btn" type="button" value="deny">Decline analytics</button></div>';
    for (const button of panel.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.value === current));
      button.addEventListener('click', () => setChoice(button.value));
    }
    footer.before(panel);
  }
  window.addEventListener('storage', (event) => {
    if (event.key === choiceKey || event.key === null) {
      if (!enabled()) stop();
      if (onPublicPage) location.reload();
    }
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && current !== choice()) {
      if (!enabled()) stop();
      if (onPublicPage) location.reload();
    }
  });
  if (enabled()) start();
}
if (typeof document !== 'undefined') mount();
