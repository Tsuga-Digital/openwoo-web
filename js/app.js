import {
  escapeHtml,
  formatCurrency,
  formatDate,
  normalizeManualTracking,
  normalizePrice,
  parseConnectionQR,
  parseTrackingBarcode,
} from './parser.js';
import { OpenWooClient, StoreRegistry } from './api.js';
import { captureProductEvent } from './analytics.js';
import { CameraScanner, scanTrackingImage } from './scanner.js';
import { languageRegions, languages, locale, messageFor, preferredLanguage, setLanguage, t, translateDocument } from './i18n.js';

const appBuild = /* @build-info */ { version: 'dev', id: 'local' };

const statusKeys = {
  processing: 'processing', 'on-hold': 'onHold', completed: 'completed', pending: 'pending',
  cancelled: 'cancelled', refunded: 'refunded', failed: 'failed', 'checkout-draft': 'checkoutDraft',
  instock: 'inStock', outofstock: 'outOfStock', onbackorder: 'onBackorder',
};
const carrierLabels = {
  usps: 'USPS', ups: 'UPS', fedex: 'FedEx', dhl: 'DHL',
  purolator: 'Purolator', estafeta: 'Estafeta', correos_de_mexico: 'Correos de México',
};
const permissionKeys = { read: 'read', write: 'write', read_write: 'readWrite' };

function statusLabel(status, fallback = status) {
  const key = statusKeys[status];
  return typeof key === 'string' ? t(key) : fallback;
}

function carrierLabel(carrier) {
  if (carrier === 'canada_post') return t('canadaPost');
  if (!carrier || carrier === 'other') return t('other');
  const label = carrierLabels[carrier];
  return typeof label === 'string' ? label : carrier;
}

const number = (value) => new Intl.NumberFormat(locale()).format(value);
const money = (amount, currency) => formatCurrency(amount, currency, locale());
const date = (value) => formatDate(value, locale());
const price = (value) => normalizePrice(value, locale());
const isolate = (value) => `\u2068${value ?? ''}\u2069`;
const html = (key, values) => escapeHtml(t(key, values));

const registry = new StoreRegistry();
let client = null;
let connectViewVersion = 0;
let activeTab = 'dashboard';
let ordersState = { page: 1, totalPages: 1, status: 'any', search: '', items: [], statuses: [] };
let ordersLoadVersion = 0;
let productsState = { page: 1, totalPages: 1, search: '', items: [] };
let customersState = { page: 1, totalPages: 1, search: '', items: [] };
let currentOrder = null;
let currentProduct = null;
let activeDialog = null;
let activeDialogVersion = 0;
let dialogTrigger = null;

const barcodeScanner = new CameraScanner('barcode-reader');
const qrScanner = new CameraScanner('qr-reader');

const $ = (id) => document.getElementById(id);

async function init() {
  registerServiceWorker();
  setupLanguageMenu();
  await applyLanguage(preferredLanguage());
  detectIosInstallHint();
  bindEvents();
  const active = registry.active();
  if (active) {
    activateStore(active);
  } else {
    showConnectView();
  }
}

function languageCode(language) {
  return language === 'en' ? 'EN' : languageRegions[language];
}

function setupLanguageMenu() {
  const menu = $('language-menu');
  const options = $('language-options');
  const select = $('settings-language-select');
  const trigger = $('language-trigger');

  for (const [localeTag, name] of Object.entries(languages)) {
    const label = `${languageCode(localeTag)} · ${name}`;
    const option = new Option(label, localeTag);
    option.lang = localeTag;
    select.add(option);

    const choice = document.createElement('button');
    choice.type = 'button';
    choice.className = 'btn';
    choice.dataset.languageChoice = localeTag;
    choice.lang = localeTag;
    choice.textContent = label;
    choice.setAttribute('aria-pressed', 'false');
    options.append(choice);
  }

  async function changeLanguage(preference) {
    if (select.disabled) return;
    select.disabled = true;
    try {
      await applyLanguage(preference);
      if ($('view-connect').classList.contains('hidden')) switchTab(activeTab);
    } finally {
      select.disabled = false;
    }
  }

  select.addEventListener('change', () => changeLanguage(select.value));
  options.addEventListener('click', (event) => {
    const choice = event.target.closest('[data-language-choice]');
    if (!choice) return;
    menu.open = false;
    trigger.focus();
    void changeLanguage(choice.dataset.languageChoice);
  });
  menu.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !menu.open) return;
    menu.open = false;
    trigger.focus();
  });
  document.addEventListener('click', (event) => {
    if (menu.open && !menu.contains(event.target)) menu.open = false;
  });
}

async function applyLanguage(preference) {
  try {
    const selected = await setLanguage(preference);
    const override = preference === selected ? preference : '';
    $('settings-language-select').value = override;
    $('language-code').textContent = languageCode(selected);
    for (const choice of $('language-options').querySelectorAll('[data-language-choice]')) {
      choice.setAttribute('aria-pressed', String(choice.dataset.languageChoice === override));
    }
    translateDocument();
    $('language-trigger').setAttribute('aria-label', `${t('language')} · ${languages[selected]}`);
    if (!$('view-connect').classList.contains('hidden')) {
      $('topbar-store-sub').textContent = t('connectSubtitle');
    }
    if ($('connect-submit-btn').disabled) $('connect-submit-btn').textContent = t('connecting');
  } catch {
    // The static English shell remains usable if the catalog request fails.
  }
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

function detectIosInstallHint() {
  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent);
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  if (isIos && !isStandalone) {
    $('ios-install-card')?.classList.remove('hidden');
  }
}

function showNotice(el, message, type = 'info') {
  el.textContent = message;
  el.className = `notice notice-${type}`;
  el.classList.remove('hidden');
}

function hideNotice(el) {
  el.classList.add('hidden');
}

function activateStore(store) {
  if (!store.token || Date.parse(store.expiresAt) <= Date.now()) {
    if (store.token) registry.expire(store.id, store.token);
    showConnectView('sessionExpired', store);
    return;
  }

  resetStoreView();
  const nextClient = new OpenWooClient(store, {
    onUnauthorized: () => {
      if (!registry.expire(store.id, store.token) || client !== nextClient) return;
      showConnectView('sessionExpired', store);
    },
  });
  client = nextClient;

  $('app-shell').classList.add('has-store');
  $('topbar-store-name').textContent = store.name || 'OpenWoo';
  $('topbar-store-sub').textContent = store.siteUrl;
  $('topbar-switch-btn').classList.remove('hidden');
  $('view-connect').classList.add('hidden');
  $('tabbar').classList.remove('hidden');

  switchTab('dashboard');
}

function resetStoreView() {
  client = null;
  if (activeDialog?.id === 'order-modal') {
    closeOrderModal();
  } else if (activeDialog) {
    closeDialog(activeDialog.id);
  }
  currentOrder = null;
  currentProduct = null;
  ordersState = { page: 1, totalPages: 1, status: 'any', search: '', items: [], statuses: [] };
  productsState = { page: 1, totalPages: 1, search: '', items: [] };
  customersState = { page: 1, totalPages: 1, search: '', items: [] };
  for (const field of ['om-note-input', 'orders-search', 'products-search', 'customers-search']) $(field).value = '';
  renderOrderStatusFilter();
  for (const field of ['kpi-sales', 'kpi-orders', 'kpi-pending', 'kpi-low-stock']) $(field).textContent = '—';
  for (const field of ['kpi-tracked-label', 'dashboard-statuses', 'dashboard-recent-orders', 'orders-list', 'products-list', 'customers-list']) {
    $(field).textContent = '';
  }
  for (const section of ['orders', 'products', 'customers']) $(`${section}-load-more`).classList.add('hidden');
}

function showConnectView(errorKey = '', store = null) {
  resetStoreView();
  connectViewVersion++;
  $('app-shell').classList.remove('has-store');
  $('view-connect').classList.remove('hidden');
  $('tabbar').classList.add('hidden');
  $('topbar-store-name').textContent = 'OpenWoo';
  $('topbar-store-sub').textContent = t('connectSubtitle');
  $('topbar-switch-btn').classList.toggle('hidden', !registry.list().length);
  $('connect-url').value = store?.siteUrl || '';
  $('connect-name').value = store?.name || '';
  for (const field of ['connect-key', 'connect-secret', 'qr-json-input']) $(field).value = '';
  for (const id of ['tab-dashboard', 'tab-orders', 'tab-products', 'tab-customers', 'tab-settings']) {
    $(id).classList.add('hidden');
  }
  if (errorKey) {
    showNotice($('connect-banner'), t(errorKey), 'error');
  } else {
    hideNotice($('connect-banner'));
  }
}

function switchTab(tab) {
  if (!client && tab !== 'settings') return;
  if (!$('view-connect').classList.contains('hidden')) connectViewVersion++;
  $('view-connect').classList.add('hidden');
  $('tabbar').classList.toggle('hidden', !client);
  $('app-shell').classList.toggle('has-store', !!client);
  const store = client?.store;
  if (store) {
    $('topbar-store-name').textContent = store.name || 'OpenWoo';
    $('topbar-store-sub').textContent = store.siteUrl;
  }
  activeTab = tab;
  for (const id of ['dashboard', 'orders', 'products', 'customers', 'settings']) {
    $(`tab-${id}`).classList.toggle('hidden', id !== tab);
  }
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const selected = btn.dataset.tab === tab;
    btn.classList.toggle('active', selected);
    if (selected) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });

  if (tab === 'dashboard') loadDashboard();
  if (tab === 'orders') {
    renderOrderStatusFilter();
    loadOrders(1, false);
  }
  if (tab === 'products') loadProducts(1, false);
  if (tab === 'customers') loadCustomers(1, false);
  if (tab === 'settings') renderSettings();
}

async function loadDashboard() {
  const session = client;
  if (!session) return;
  const notice = $('dashboard-notice');
  showNotice(notice, t('loading'), 'status');
  try {
    const periodVal = $('dashboard-period').value || 'all';
    const params = periodVal === 'all'
      ? {}
      : {
          before: new Date().toISOString(),
          after: new Date(Date.now() - Number(periodVal) * 86400000).toISOString(),
        };
    const data = await session.dashboard(params);
    if (session !== client) return;
    hideNotice(notice);
    $('kpi-sales').textContent = money(data.gross_sales, data.currency);
    $('kpi-orders').textContent = number(data.orders_count ?? 0);
    $('kpi-pending').textContent = number(data.pending_fulfillment_count ?? 0);
    $('kpi-low-stock').textContent = number(data.low_stock_count ?? 0);
    $('kpi-tracked-label').textContent = t('trackedCount', { count: number(data.tracked_count ?? 0) });

    const statuses = Object.entries(data.status_counts || {});
    $('dashboard-statuses').innerHTML = statuses.length
      ? statuses.map(([slug, count]) => {
          const label = ordersState.statuses.find(({ status }) => status === slug)?.label;
          return `<button class="btn btn-sm" type="button" data-order-status="${escapeHtml(slug)}">${escapeHtml(statusLabel(slug, label))} · ${number(count)}</button>`;
        }).join('')
      : `<span class="muted">${html('noOrdersPeriod')}</span>`;

    const recent = data.recent_orders || [];
    $('dashboard-recent-orders').innerHTML = recent.length
      ? recent.map(renderOrderCard).join('')
      : `<div class="notice">${html('noRecentOrders')}</div>`;
  } catch (err) {
    if (session === client) showNotice(notice, messageFor(err, 'dashboardError'), 'error');
  }
}

function renderOrderStatusFilter() {
  const filter = $('orders-status-filter');
  const statuses = new Map([['any', t('all')]]);
  const catalog = ordersState.statuses.length
    ? ordersState.statuses
    : ['pending', 'processing', 'on-hold', 'completed', 'cancelled', 'refunded', 'failed'].map((status) => ({ status }));
  for (const { status, label } of catalog) {
    if (status && status !== 'any') statuses.set(status, statusLabel(status, label));
  }
  if (!statuses.has(ordersState.status)) {
    statuses.set(ordersState.status, statusLabel(ordersState.status));
  }
  filter.replaceChildren(...Array.from(statuses, ([slug, label]) => new Option(label, slug)));
  filter.value = ordersState.status;
}

function openOrdersWithStatus(status = 'any') {
  ordersState.status = status;
  ordersState.search = '';
  $('orders-search').value = '';
  switchTab('orders');
}

async function loadOrders(page = 1, append = false) {
  const session = client;
  if (!session) return;
  const version = ++ordersLoadVersion;
  const notice = $('orders-notice');
  showNotice(notice, t('loading'), 'status');
  try {
    const data = await session.listOrders({
      page,
      perPage: 20,
      status: ordersState.status,
      search: ordersState.search,
    });
    if (session !== client || version !== ordersLoadVersion) return;
    if (Array.isArray(data.available_statuses) && data.available_statuses.length) {
      ordersState.statuses = data.available_statuses;
      renderOrderStatusFilter();
    }
    hideNotice(notice);
    ordersState.page = data.page || page;
    ordersState.totalPages = data.total_pages || 1;
    const incoming = data.orders || [];
    ordersState.items = append ? [...ordersState.items, ...incoming] : incoming;

    $('orders-list').innerHTML = ordersState.items.length
      ? ordersState.items.map(renderOrderCard).join('')
      : `<div class="notice">${html('noOrders')}</div>`;
    $('orders-load-more').classList.toggle('hidden', ordersState.page >= ordersState.totalPages);
  } catch (err) {
    if (session === client && version === ordersLoadVersion) showNotice(notice, messageFor(err, 'ordersError'), 'error');
  }
}

function openDialog(id) {
  dialogTrigger = document.activeElement;
  activeDialog = $(id);
  activeDialog.classList.remove('hidden');
  $('app-shell').inert = true;
  activeDialog.focus();
  return ++activeDialogVersion;
}

function dialogIsOpen(version) {
  return activeDialog !== null && activeDialogVersion === version;
}

function closeDialog(id) {
  $(id).classList.add('hidden');
  activeDialog = null;
  $('app-shell').inert = false;
  dialogTrigger?.focus();
  dialogTrigger = null;
}

function buildLabel(build) {
  return `${build.version} · ${build.id.slice(0, 10)}`;
}

async function checkAppVersion(dialog) {
  const status = $('version-status');
  const button = $('version-check-btn');
  button.disabled = true;
  showNotice(status, t('loading'), 'status');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch('/version.json', { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error('Release version unavailable');
    const latest = await response.json();
    if (typeof latest.version !== 'string' || !/^[a-f0-9]{16}$/.test(latest.id)) {
      throw new Error('Invalid release version');
    }
    if (!dialogIsOpen(dialog)) return;
    if (latest.id === appBuild.id) {
      showNotice(status, t('versionUpToDate'), 'ok');
    } else {
      showNotice(status, t('versionUpdateAvailable', { version: isolate(buildLabel(latest)) }), 'info');
    }
  } catch {
    if (dialogIsOpen(dialog)) showNotice(status, t('versionCheckFailed'), 'error');
  } finally {
    clearTimeout(timeout);
    if (dialogIsOpen(dialog)) button.disabled = false;
  }
}

function renderOrderCard(o) {
  const trackingBadge = o.tracking_number
    ? `<bdi class="badge badge-completed mono">${escapeHtml(o.tracking_number)}</bdi>`
    : '';
  return `
    <button class="list-item" data-order-id="${o.id}" type="button">
      <div class="stack" style="gap:4px;">
        <div class="row" style="gap:8px;">
          <strong>#${escapeHtml(o.number || o.id)}</strong>
          <span class="badge badge-${escapeHtml(o.status)}">${escapeHtml(statusLabel(o.status, o.status_label || o.status))}</span>
          ${trackingBadge}
        </div>
        <div class="muted"><bdi>${escapeHtml(o.customer_name || t('guest'))}</bdi> · ${html('itemCount', { count: number(o.item_count || 0) })} · ${escapeHtml(date(o.date_created_gmt || o.date_created))}</div>
      </div>
      <strong>${escapeHtml(money(o.total, o.currency))}</strong>
    </button>
  `;
}

let showedTrackingScanTip = false;
let trackingScanTimer;
let trackingScanVersion = 0;

function showTrackingScanTip() {
  if (showedTrackingScanTip) return;
  showedTrackingScanTip = true;
  try {
    if (localStorage.getItem('openwoo_tracking_scan_tip')) return;
    localStorage.setItem('openwoo_tracking_scan_tip', '1');
  } catch {
    // The in-memory flag still keeps the tip from repeating on this page.
  }
  $('om-scan-tip').classList.remove('hidden');
}

function hideTrackingScanner() {
  trackingScanVersion++;
  clearTimeout(trackingScanTimer);
  $('om-scanner-wrap').classList.add('hidden');
  $('om-scan-btn').disabled = false;
}

function showCapturedTracking(parsed) {
  $('om-scan-tip').classList.add('hidden');
  clearTrackingInputError();
  $('om-tracking-input').value = parsed.trackingNumber;
  $('om-carrier-select').value = parsed.detectedCarrier;
  const feedback = $('om-tracking-feedback');
  showNotice(feedback, t('capturedTracking', {
    tracking: isolate(parsed.trackingNumber), carrier: carrierLabel(parsed.detectedCarrier),
  }), 'ok');
  feedback.scrollIntoView({ block: 'nearest' });
}

function clearTrackingInputError() {
  const input = $('om-tracking-input');
  if (!input.hasAttribute('aria-invalid')) return;
  input.removeAttribute('aria-invalid');
  input.removeAttribute('aria-describedby');
  hideNotice($('om-tracking-save-feedback'));
}

async function openOrderModal(orderId) {
  if (!client) return;
  const dialog = openDialog('order-modal');
  $('om-title').textContent = t('order');
  $('om-subtitle').textContent = '';
  $('om-content').classList.add('hidden');
  showNotice($('om-notice'), t('loading'), 'status');
  hideTrackingScanner();
  hideNotice($('om-tracking-feedback'));
  clearTrackingInputError();
  hideNotice($('om-tracking-save-feedback'));
  $('om-save-tracking-btn').disabled = false;
  $('om-scan-tip').classList.add('hidden');
  try {
    const [order, notesRes] = await Promise.all([
      client.getOrder(orderId),
      client.getOrderNotes(orderId).catch(() => ({ notes: [] })),
    ]);
    if (!dialogIsOpen(dialog)) return;
    currentOrder = order;
    renderOrderModal(order, notesRes.notes || []);
    hideNotice($('om-notice'));
    $('om-content').classList.remove('hidden');
    showTrackingScanTip();
  } catch (err) {
    if (dialogIsOpen(dialog)) showNotice($('om-notice'), messageFor(err, 'orderError'), 'error');
  }
}

function renderOrderModal(o, notes) {
  $('om-title').textContent = t('orderNumber', { number: isolate(o.number || o.id) });
  $('om-subtitle').textContent = `${o.customer_name || t('guest')} · ${date(o.date_created_gmt || o.date_created)}`;
  $('om-total').textContent = money(o.total, o.currency);

  const statuses = o.available_statuses || [
    { status: 'pending' },
    { status: 'processing' },
    { status: 'on-hold' },
    { status: 'completed' },
    { status: 'cancelled' },
  ];
  $('om-status').innerHTML = statuses
    .map((s) => `<option value="${escapeHtml(s.status)}" ${s.status === o.status ? 'selected' : ''}>${escapeHtml(statusLabel(s.status, s.label || s.status))}</option>`)
    .join('');

  $('om-current-tracking').textContent = o.tracking_number
    ? t('assignedTracking', { tracking: isolate(o.tracking_number), carrier: carrierLabel(o.tracking_carrier) })
    : t('noTracking');
  $('om-tracking-input').value = o.tracking_number || '';
  $('om-carrier-select').value = o.tracking_carrier || $('om-carrier-select').options[0].value;

  $('om-items').innerHTML = (o.line_items || []).map((it) => `
    <div class="row-between" style="font-size:14px;">
      <span>${escapeHtml(it.name)} × ${number(it.quantity)}${it.sku ? ` <span class="muted">(${escapeHtml(it.sku)})</span>` : ''}</span>
      <strong>${escapeHtml(money(it.total, o.currency))}</strong>
    </div>
  `).join('') || `<div class="muted">${html('noItems')}</div>`;

  $('om-billing').innerHTML = formatAddressHtml(o.billing);
  $('om-shipping').innerHTML = formatAddressHtml(o.shipping);
  renderNotes(notes);
}

function renderNotes(notes) {
  $('om-notes-list').innerHTML = notes.length
    ? notes.map((n) => `
        <div class="notice" style="font-size:13px;">
          <div>${escapeHtml(n.note)}</div>
          <div class="muted" style="font-size:11px; margin-top:4px;">${escapeHtml(n.author || t('system'))} · ${escapeHtml(date(n.date_created_gmt))}</div>
        </div>
      `).join('')
    : `<div class="muted">${html('noNotes')}</div>`;
}

function formatAddressHtml(addr) {
  if (!addr) return '—';
  const lines = [
    [addr.first_name, addr.last_name].filter(Boolean).join(' '),
    addr.company,
    addr.address_1,
    addr.address_2,
    [addr.city, addr.state, addr.postcode].filter(Boolean).join(', '),
    addr.country,
    addr.email,
    addr.phone,
  ].filter(Boolean);
  return lines.length ? lines.map(escapeHtml).join('<br>') : '—';
}

async function closeOrderModal() {
  hideTrackingScanner();
  closeDialog('order-modal');
  currentOrder = null;
  await barcodeScanner.stop();
}

async function loadProducts(page = 1, append = false) {
  const session = client;
  if (!session) return;
  const notice = $('products-notice');
  showNotice(notice, t('loading'), 'status');
  try {
    const data = await session.listProducts({ page, perPage: 20, search: productsState.search });
    if (session !== client) return;
    hideNotice(notice);
    productsState.page = data.page || page;
    productsState.totalPages = data.total_pages || 1;
    const incoming = data.products || [];
    productsState.items = append ? [...productsState.items, ...incoming] : incoming;
    const currency = registry.active()?.currency || 'USD';

    $('products-list').innerHTML = productsState.items.length
      ? productsState.items.map((p) => `
          <button class="list-item" data-product-id="${p.id}" type="button">
            <div class="stack" style="gap:4px;">
              <strong dir="auto">${escapeHtml(p.name)}</strong>
              <div class="row" style="gap:6px;">
                <span class="badge badge-${escapeHtml(p.stock_status)}">${escapeHtml(statusLabel(p.stock_status))}${p.manage_stock && p.stock_quantity !== null ? ` (${number(p.stock_quantity)})` : ''}</span>
                ${p.sku ? `<span class="muted mono">${escapeHtml(p.sku)}</span>` : ''}
                ${p.has_variations ? `<span class="badge">${html('variable')}</span>` : ''}
              </div>
            </div>
            <strong>${escapeHtml(money(p.price || p.regular_price, currency))}</strong>
          </button>
        `).join('')
      : `<div class="notice">${html('noProducts')}</div>`;

    $('products-load-more').classList.toggle('hidden', productsState.page >= productsState.totalPages);
  } catch (err) {
    if (session === client) showNotice(notice, messageFor(err, 'productsError'), 'error');
  }
}

async function openProductModal(productId) {
  if (!client) return;
  const dialog = openDialog('product-modal');
  $('pm-title').textContent = t('product');
  $('pm-form').classList.add('hidden');
  showNotice($('pm-notice'), t('loading'), 'status');
  try {
    const p = await client.getProduct(productId);
    if (!dialogIsOpen(dialog)) return;
    renderProductForm(p);
    const readOnly = !canEditProducts(client);
    $('pm-fields').disabled = readOnly;
    $('pm-save-btn').disabled = readOnly;
    $('pm-save-btn').classList.toggle('hidden', readOnly);
    if (readOnly) showNotice($('pm-notice'), t('forbidden'), 'info');
    else hideNotice($('pm-notice'));
    $('pm-form').classList.remove('hidden');
  } catch (err) {
    if (dialogIsOpen(dialog)) showNotice($('pm-notice'), messageFor(err, 'productError'), 'error');
  }
}

function canEditProducts(session) {
  return ['write', 'read_write'].includes(session?.store.permissions);
}

function renderProductForm(p) {
  currentProduct = p;
  $('pm-title').textContent = p.name;
  $('pm-name').value = p.name || '';
  $('pm-regular-price').value = p.regular_price || '';
  $('pm-sale-price').value = p.sale_price || '';
  $('pm-stock-qty').value = p.stock_quantity ?? '';
  $('pm-stock-qty').disabled = !p.manage_stock || p.stock_managed_by_parent;
  $('pm-stock-status').value = p.stock_status || 'instock';

  const vars = p.variations || [];
  $('pm-variations-wrap').classList.toggle('hidden', !vars.length);
  $('pm-variations-list').innerHTML = vars.map((v) => {
    const label = Object.entries(v.attributes || {}).map(([k, val]) => `${k}: ${val}`).join(', ') || `#${v.id}`;
    return `
      <div class="variation stack" data-variation-id="${v.id}">
        <strong>${escapeHtml(label)} ${v.sku ? `<span class="muted mono">(${escapeHtml(v.sku)})</span>` : ''}</strong>
        <div class="grid-2">
          <input class="input var-regular" type="text" inputmode="decimal" placeholder="${html('regularPrice')}" aria-label="${html('regularPrice')}" value="${escapeHtml(v.regular_price || '')}">
          <input class="input var-sale" type="text" inputmode="decimal" placeholder="${html('salePrice')}" aria-label="${html('salePrice')}" value="${escapeHtml(v.sale_price || '')}">
        </div>
        <div class="grid-2">
          <input class="input var-qty" type="number" min="0" placeholder="${html('stockQuantity')}" aria-label="${html('stockQuantity')}" value="${v.stock_quantity ?? ''}" ${v.manage_stock && !v.stock_managed_by_parent ? '' : 'disabled'}>
          <select class="select var-status" aria-label="${html('stockStatus')}">
            <option value="instock" ${v.stock_status === 'instock' ? 'selected' : ''}>${html('inStock')}</option>
            <option value="outofstock" ${v.stock_status === 'outofstock' ? 'selected' : ''}>${html('outOfStock')}</option>
            <option value="onbackorder" ${v.stock_status === 'onbackorder' ? 'selected' : ''}>${html('onBackorder')}</option>
          </select>
        </div>
      </div>
    `;
  }).join('');
}

function productChanges(product, fields) {
  const changes = {};
  for (const [key, value] of Object.entries(fields)) {
    if (key === 'regular_price' || key === 'sale_price') {
      if (value !== String(product[key] ?? '')) changes[key] = price(value);
    } else if (value !== product[key]) {
      changes[key] = value;
    }
  }
  return changes;
}

async function loadCustomers(page = 1, append = false) {
  const session = client;
  if (!session) return;
  const notice = $('customers-notice');
  showNotice(notice, t('loading'), 'status');
  try {
    const data = await session.listCustomers({ page, perPage: 20, search: customersState.search });
    if (session !== client) return;
    hideNotice(notice);
    customersState.page = data.page || page;
    customersState.totalPages = data.total_pages || 1;
    const incoming = data.customers || [];
    customersState.items = append ? [...customersState.items, ...incoming] : incoming;

    $('customers-list').innerHTML = customersState.items.length
      ? customersState.items.map((c) => `
          <button class="list-item" data-customer-id="${c.id}" type="button">
            <div class="stack" style="gap:3px;">
              <strong dir="auto">${escapeHtml(c.name || c.email)}</strong>
              <span class="muted"><bdi>${escapeHtml(c.email)}</bdi></span>
            </div>
            <span class="result-arrow" aria-hidden="true"></span>
          </button>
        `).join('')
      : `<div class="notice">${html('noCustomers')}</div>`;

    $('customers-load-more').classList.toggle('hidden', customersState.page >= customersState.totalPages);
  } catch (err) {
    if (session === client) showNotice(notice, messageFor(err, 'customersError'), 'error');
  }
}

async function openCustomerModal(customerId) {
  if (!client) return;
  const dialog = openDialog('customer-modal');
  $('cm-title').textContent = t('customer');
  $('cm-email').textContent = '';
  $('cm-content').classList.add('hidden');
  showNotice($('cm-notice'), t('loading'), 'status');
  try {
    const c = await client.getCustomer(customerId);
    if (!dialogIsOpen(dialog)) return;
    const currency = registry.active()?.currency || 'USD';
    $('cm-title').textContent = c.name || c.email;
    $('cm-email').textContent = c.email || '';
    $('cm-stats').innerHTML = `
      <span class="badge">${html('orderCount', { count: number(c.orders_count ?? 0) })}</span>
      <span class="badge">${html('totalSpent', { amount: money(c.total_spent || 0, currency) })}</span>
    `;
    $('cm-billing').innerHTML = formatAddressHtml(c.billing);
    $('cm-shipping').innerHTML = formatAddressHtml(c.shipping);
    hideNotice($('cm-notice'));
    $('cm-content').classList.remove('hidden');
  } catch (err) {
    if (dialogIsOpen(dialog)) showNotice($('cm-notice'), messageFor(err, 'customerError'), 'error');
  }
}

function renderSettings() {
  const stores = registry.list();
  const active = client?.store;
  $('settings-stores-list').innerHTML = stores.map((s) => `
    <div class="row-between store-row">
      <div>
        <strong>${escapeHtml(s.name)}</strong> ${active?.id === s.id ? `<span class="badge badge-completed">${html('active')}</span>` : ''}
        <div class="muted" dir="auto">${escapeHtml(s.siteUrl)}</div>
      </div>
      <div class="row">
        ${active?.id !== s.id ? `<button class="btn btn-sm" data-select-store="${escapeHtml(s.id)}" type="button">${html('useStore')}</button>` : ''}
        <button class="btn btn-danger btn-sm" data-remove-store="${escapeHtml(s.id)}" type="button">${html('remove')}</button>
      </div>
    </div>
  `).join('');

  $('settings-session-info').textContent = active
    ? t('sessionInfo', {
        site: isolate(active.siteUrl),
        permissions: t(permissionKeys[active.permissions] || 'read'),
        date: date(active.expiresAt),
      })
    : t('notConnected');
  $('settings-logout-btn').disabled = !active;
}

function fillPairingForm({ siteUrl, consumerKey, consumerSecret, name }) {
  $('connect-url').value = siteUrl;
  $('connect-key').value = consumerKey;
  $('connect-secret').value = consumerSecret;
  $('connect-name').value = name;
  const banner = $('connect-banner');
  showNotice(banner, t('paired'), 'ok');
  banner.focus();
}

function bindEvents() {
  document.addEventListener('keydown', (event) => {
    if (!activeDialog) return;
    if (event.key === 'Escape') {
      activeDialog.querySelector('.dialog-close').click();
      return;
    }
    if (event.key !== 'Tab') return;
    const controls = [...activeDialog.querySelectorAll('button, select, input, textarea')]
      .filter((control) => !control.disabled && control.getClientRects().length);
    const first = controls.at(0);
    const last = controls.at(-1);
    if (event.shiftKey && (document.activeElement === first || document.activeElement === activeDialog)) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  });

  // Connect form
  $('connect-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('connect-submit-btn');
    if (btn.disabled) return;
    const attempt = connectViewVersion;
    captureProductEvent('connection_started');
    const banner = $('connect-banner');
    hideNotice(banner);
    btn.disabled = true;
    $('scan-qr-btn').disabled = true;
    $('import-qr-btn').disabled = true;
    btn.textContent = t('connecting');
    try {
      const store = await OpenWooClient.createSession({
        siteUrl: $('connect-url').value,
        username: $('connect-key').value.trim(),
        secret: $('connect-secret').value.trim(),
        remember: $('connect-remember').checked,
        name: $('connect-name').value.trim(),
      });
      if (attempt !== connectViewVersion) {
        new OpenWooClient(store).logout().catch(() => {});
        return;
      }
      $('connect-secret').value = '';
      const saved = registry.upsert(store);
      activateStore(saved);
      captureProductEvent('connection_completed');
    } catch (err) {
      if (attempt === connectViewVersion) {
        captureProductEvent('connection_failed');
        showNotice(banner, messageFor(err, 'connectError'), 'error');
      }
    } finally {
      btn.disabled = false;
      $('scan-qr-btn').disabled = false;
      $('import-qr-btn').disabled = false;
      btn.textContent = t('connect');
    }
  });

  $('import-qr-btn').addEventListener('click', () => {
    try {
      const parsed = parseConnectionQR($('qr-json-input').value);
      $('qr-json-input').value = '';
      fillPairingForm(parsed);
    } catch (err) {
      showNotice($('connect-banner'), messageFor(err), 'error');
    }
  });

  $('scan-qr-btn').addEventListener('click', async () => {
    const dialog = openDialog('qr-modal');
    const status = $('qr-status');
    status.textContent = t('startingCamera');
    try {
      await qrScanner.start({
        mode: 'qr',
        onDecode: (text) => {
          if (!dialogIsOpen(dialog)) return;
          try {
            const parsed = parseConnectionQR(text);
            void qrScanner.stop();
            closeDialog('qr-modal');
            fillPairingForm(parsed);
          } catch (err) {
            status.textContent = messageFor(err);
          }
        },
      });
      if (dialogIsOpen(dialog)) status.textContent = t('cameraAim');
    } catch (err) {
      if (dialogIsOpen(dialog)) status.textContent = messageFor(err, 'scannerUnavailable');
    }
  });

  $('qr-close').addEventListener('click', () => {
    closeDialog('qr-modal');
    void qrScanner.stop();
  });

  // Tab bar
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  $('topbar-switch-btn').addEventListener('click', () => switchTab('settings'));
  $('dash-view-orders-btn').addEventListener('click', () => openOrdersWithStatus());

  // Dashboard
  $('dashboard-period').addEventListener('change', loadDashboard);
  $('dashboard-refresh-btn').addEventListener('click', loadDashboard);
  $('dashboard-statuses').addEventListener('click', (e) => {
    const button = e.target.closest('[data-order-status]');
    if (button) openOrdersWithStatus(button.dataset.orderStatus);
  });
  $('dashboard-recent-orders').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-order-id]');
    if (btn) openOrderModal(btn.dataset.orderId);
  });

  // Orders
  $('orders-refresh-btn').addEventListener('click', () => loadOrders(1, false));
  $('orders-load-more').addEventListener('click', () => loadOrders(ordersState.page + 1, true));
  let orderTimer;
  $('orders-search').addEventListener('input', (e) => {
    clearTimeout(orderTimer);
    const session = client;
    orderTimer = setTimeout(() => {
      if (session !== client) return;
      ordersState.search = e.target.value.trim();
      loadOrders(1, false);
    }, 300);
  });
  $('orders-status-filter').addEventListener('change', (e) => {
    ordersState.status = e.target.value;
    loadOrders(1, false);
  });
  $('orders-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-order-id]');
    if (btn) openOrderModal(btn.dataset.orderId);
  });

  // Order Modal actions
  $('om-close').addEventListener('click', closeOrderModal);
  $('om-status').addEventListener('change', async (e) => {
    const session = client;
    const dialog = activeDialogVersion;
    if (!session || !currentOrder) return;
    try {
      const updated = await session.updateOrderStatus(currentOrder.id, e.target.value);
      if (!dialogIsOpen(dialog)) return;
      currentOrder = updated;
      showNotice($('om-notice'), t('updatedStatus', { status: statusLabel(updated.status, updated.status_label) }), 'ok');
      loadOrders(1, false);
    } catch (err) {
      if (dialogIsOpen(dialog)) showNotice($('om-notice'), messageFor(err), 'error');
    }
  });

  $('om-dismiss-scan-tip').addEventListener('click', () => {
    $('om-scan-tip').classList.add('hidden');
    ($('om-scan-btn').disabled ? $('om-stop-scan-btn') : $('om-scan-btn')).focus();
  });

  $('om-scan-btn').addEventListener('click', async () => {
    const dialog = activeDialogVersion;
    const scan = ++trackingScanVersion;
    const scanIsCurrent = () => scan === trackingScanVersion && dialogIsOpen(dialog);
    const scannerWrap = $('om-scanner-wrap');
    const feedback = $('om-tracking-feedback');
    let rejectedBarcode = false;
    $('om-scan-btn').disabled = true;
    scannerWrap.classList.remove('hidden');
    showNotice(feedback, t('startingCamera'), 'status');
    try {
      await barcodeScanner.start({
        mode: 'barcode',
        previewHeight: $('barcode-preview').clientHeight || undefined,
        onDecode: (rawText) => {
          if (!scanIsCurrent()) return;
          const parsed = parseTrackingBarcode(rawText);
          if (!parsed) {
            clearTimeout(trackingScanTimer);
            if (!rejectedBarcode) showNotice(feedback, t('unrecognizedScan'), 'info');
            rejectedBarcode = true;
            return;
          }
          void barcodeScanner.stop();
          barcodeScanner.playBeep();
          hideTrackingScanner();
          showCapturedTracking(parsed);
        },
      });
      if (scanIsCurrent() && !rejectedBarcode) {
        showNotice(feedback, t('trackingScanSeeking'), 'status');
        feedback.scrollIntoView({ block: 'nearest' });
        trackingScanTimer = setTimeout(() => {
          if (scanIsCurrent()) showNotice(feedback, t('trackingScanRetry'), 'info');
        }, 5000);
      }
    } catch (err) {
      if (!scanIsCurrent()) return;
      hideTrackingScanner();
      showNotice(feedback, messageFor(err, 'scannerUnavailable'), 'error');
      feedback.scrollIntoView({ block: 'nearest' });
    }
  });

  $('om-stop-scan-btn').addEventListener('click', () => {
    void barcodeScanner.stop();
    hideTrackingScanner();
    hideNotice($('om-tracking-feedback'));
    $('om-scan-btn').focus();
  });

  $('om-photo-btn').addEventListener('click', () => $('om-photo-input').click());
  $('om-photo-input').addEventListener('change', async (event) => {
    const input = event.currentTarget;
    const file = input.files[0];
    input.value = '';
    if (!file) return;

    const dialog = activeDialogVersion;
    hideTrackingScanner();
    const scan = trackingScanVersion;
    const isCurrent = () => scan === trackingScanVersion && dialogIsOpen(dialog);
    const feedback = $('om-tracking-feedback');
    showNotice(feedback, t('loading'), 'status');
    try {
      await barcodeScanner.stop();
      if (!isCurrent()) return;
      const raw = await scanTrackingImage(file);
      if (!isCurrent()) return;
      const parsed = parseTrackingBarcode(raw);
      if (parsed) {
        showCapturedTracking(parsed);
        return;
      }
    } catch {
      // A photo that cannot be opened or decoded uses the same retry message.
    }
    if (!isCurrent()) return;
    showNotice(feedback, t('labelImageUnreadable'), 'error');
    feedback.scrollIntoView({ block: 'nearest' });
  });

  $('om-tracking-input').addEventListener('input', clearTrackingInputError);

  $('om-save-tracking-btn').addEventListener('click', async (event) => {
    const session = client;
    const dialog = activeDialogVersion;
    const button = event.currentTarget;
    if (!session || !currentOrder || button.disabled) return;
    const input = $('om-tracking-input');
    const feedback = $('om-tracking-save-feedback');
    const tracking = normalizeManualTracking(input.value);
    if (!tracking) {
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', feedback.id);
      showNotice(feedback, t('missingTracking'), 'error');
      feedback.scrollIntoView({ block: 'nearest' });
      return;
    }
    clearTrackingInputError();
    if ($('om-scan-btn').disabled) {
      void barcodeScanner.stop();
    }
    hideTrackingScanner();
    hideNotice($('om-tracking-feedback'));
    button.disabled = true;
    showNotice(feedback, t('loading'), 'status');
    feedback.scrollIntoView({ block: 'nearest' });
    try {
      const updated = await session.assignTracking(currentOrder.id, tracking, $('om-carrier-select').value);
      if (!dialogIsOpen(dialog)) return;
      currentOrder = updated;
      const notesRes = await session.getOrderNotes(currentOrder.id).catch(() => ({ notes: [] }));
      if (!dialogIsOpen(dialog)) return;
      renderOrderModal(updated, notesRes.notes || []);
      showNotice(feedback, t('trackingSaved', { tracking: isolate(tracking), number: isolate(updated.number) }), 'ok');
      feedback.scrollIntoView({ block: 'nearest' });
      loadOrders(1, false);
    } catch (err) {
      if (!dialogIsOpen(dialog)) return;
      showNotice(feedback, messageFor(err), 'error');
      feedback.scrollIntoView({ block: 'nearest' });
    } finally {
      if (dialogIsOpen(dialog)) button.disabled = false;
    }
  });

  $('om-add-note-btn').addEventListener('click', async () => {
    const session = client;
    const dialog = activeDialogVersion;
    if (!session || !currentOrder) return;
    const note = $('om-note-input').value.trim();
    if (!note) return;
    try {
      await session.addOrderNote(currentOrder.id, note, false);
      if (!dialogIsOpen(dialog)) return;
      $('om-note-input').value = '';
      const notesRes = await session.getOrderNotes(currentOrder.id);
      if (!dialogIsOpen(dialog)) return;
      renderNotes(notesRes.notes || []);
      showNotice($('om-notice'), t('noteAdded'), 'ok');
    } catch (err) {
      if (dialogIsOpen(dialog)) showNotice($('om-notice'), messageFor(err), 'error');
    }
  });

  // Products
  $('products-refresh-btn').addEventListener('click', () => loadProducts(1, false));
  $('products-load-more').addEventListener('click', () => loadProducts(productsState.page + 1, true));
  let prodTimer;
  $('products-search').addEventListener('input', (e) => {
    clearTimeout(prodTimer);
    const session = client;
    prodTimer = setTimeout(() => {
      if (session !== client) return;
      productsState.search = e.target.value.trim();
      loadProducts(1, false);
    }, 300);
  });
  $('products-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-product-id]');
    if (btn) openProductModal(btn.dataset.productId);
  });
  $('pm-close').addEventListener('click', () => {
    closeDialog('product-modal');
    currentProduct = null;
  });
  $('pm-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const session = client;
    const dialog = activeDialogVersion;
    if (!canEditProducts(session) || !currentProduct || $('pm-save-btn').disabled) return;
    const focused = document.activeElement;
    if (e.currentTarget.contains(focused) && focused.matches('input, select, textarea')) focused.blur();
    const feedback = $('pm-notice');
    try {
      const fields = {
        name: $('pm-name').value.trim(),
        regular_price: $('pm-regular-price').value,
        sale_price: $('pm-sale-price').value,
        stock_status: $('pm-stock-status').value,
      };
      const quantity = $('pm-stock-qty');
      if (!quantity.disabled && quantity.value !== '') fields.stock_quantity = Number(quantity.value);
      const payload = productChanges(currentProduct, fields);
      const baseline = new Map((currentProduct.variations || []).map((item) => [Number(item.id), item]));
      const variations = [];
      for (const card of $('pm-variations-list').querySelectorAll('[data-variation-id]')) {
        const id = Number(card.dataset.variationId);
        const original = baseline.get(id);
        if (!original) continue;
        const fields = {
          regular_price: card.querySelector('.var-regular').value,
          sale_price: card.querySelector('.var-sale').value,
          stock_status: card.querySelector('.var-status').value,
        };
        const quantity = card.querySelector('.var-qty');
        if (!quantity.disabled && quantity.value !== '') fields.stock_quantity = Number(quantity.value);
        const changes = productChanges(original, fields);
        if (Object.keys(changes).length) variations.push({ id, ...changes });
      }
      if (variations.length) payload.variations = variations;
      if (!Object.keys(payload).length) return;
      $('pm-save-btn').disabled = true;
      $('pm-fields').disabled = true;
      showNotice(feedback, t('loading'), 'status');
      const updated = await session.updateProduct(currentProduct.id, payload);
      if (!dialogIsOpen(dialog)) return;
      renderProductForm(updated);
      showNotice(feedback, t('productSaved'), 'ok');
      feedback.scrollIntoView({ block: 'nearest' });
      loadProducts(1, false);
    } catch (err) {
      if (dialogIsOpen(dialog)) {
        showNotice(feedback, messageFor(err), 'error');
        feedback.scrollIntoView({ block: 'nearest' });
      }
    } finally {
      if (dialogIsOpen(dialog)) {
        $('pm-save-btn').disabled = false;
        $('pm-fields').disabled = false;
      }
    }
  });

  // Customers
  $('customers-refresh-btn').addEventListener('click', () => loadCustomers(1, false));
  $('customers-load-more').addEventListener('click', () => loadCustomers(customersState.page + 1, true));
  let custTimer;
  $('customers-search').addEventListener('input', (e) => {
    clearTimeout(custTimer);
    const session = client;
    custTimer = setTimeout(() => {
      if (session !== client) return;
      customersState.search = e.target.value.trim();
      loadCustomers(1, false);
    }, 300);
  });
  $('customers-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-customer-id]');
    if (btn) openCustomerModal(btn.dataset.customerId);
  });
  $('cm-close').addEventListener('click', () => closeDialog('customer-modal'));

  // Settings
  $('settings-add-store-btn').addEventListener('click', () => showConnectView());
  $('settings-version-btn').addEventListener('click', () => {
    $('version-build').textContent = buildLabel(appBuild);
    checkAppVersion(openDialog('version-modal'));
  });
  $('version-check-btn').addEventListener('click', () => checkAppVersion(activeDialogVersion));
  $('version-close').addEventListener('click', () => closeDialog('version-modal'));
  $('settings-logout-btn').addEventListener('click', () => {
    if (client) removeStore(client.store.id);
  });

  $('settings-stores-list').addEventListener('click', (e) => {
    const sel = e.target.closest('[data-select-store]');
    if (sel && registry.select(sel.dataset.selectStore)) {
      activateStore(registry.active());
      return;
    }
    const rem = e.target.closest('[data-remove-store]');
    if (rem) removeStore(rem.dataset.removeStore);
  });
}

function removeStore(id) {
  const store = registry.list().find((entry) => entry.id === id);
  if (!store) return;
  const wasSelected = registry.active()?.id === id;
  registry.remove(id);
  if (store.token) new OpenWooClient(store).logout().catch(() => {});

  if (!wasSelected) {
    renderSettings();
    return;
  }
  const next = registry.active();
  if (next) activateStore(next);
  else showConnectView();
}

init();
