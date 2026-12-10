/**
 * Multi-store session registry and OpenWoo Companion REST client.
 * Never persists long-lived WooCommerce consumer secrets; exchanges them for revocable Bearer tokens.
 */

import { normalizeStoreUrl } from './parser.js';

const STORAGE_KEY = 'openwoo_stores_v1';

function encodeBasic(user, pass) {
  const bytes = new TextEncoder().encode(`${user}:${pass}`);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return 'Basic ' + btoa(binary);
}

export class StoreRegistry {
  constructor(storage = globalThis.localStorage) {
    this.storage = storage;
    this.state = { stores: [], activeId: null };
    this.load();
  }

  load() {
    try {
      const raw = this.storage?.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.stores)) {
        this.state = {
          stores: parsed.stores,
          activeId: parsed.activeId || null,
        };
      }
    } catch {
      this.state = { stores: [], activeId: null };
    }
  }

  save() {
    try {
      this.storage?.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Ignore storage quota errors in private browsing.
    }
  }

  list() {
    return this.state.stores;
  }

  active() {
    return this.state.stores.find((s) => s.id === this.state.activeId) || null;
  }

  select(id) {
    if (!this.state.stores.some((s) => s.id === id)) return false;
    this.state.activeId = id;
    this.save();
    return true;
  }

  upsert(entry) {
    const idx = this.state.stores.findIndex((s) => s.id === entry.id || s.siteUrl === entry.siteUrl);
    if (idx >= 0) {
      const id = this.state.stores[idx].id;
      this.state.stores[idx] = { ...this.state.stores[idx], ...entry, id };
      this.state.activeId = id;
    } else {
      this.state.stores.push(entry);
      this.state.activeId = entry.id;
    }
    this.save();
    return this.active();
  }

  expire(id, token) {
    const index = this.state.stores.findIndex((store) => store.id === id && store.token === token);
    if (index < 0) return false;
    this.state.stores[index] = { ...this.state.stores[index], token: null };
    this.save();
    return true;
  }

  remove(id) {
    this.state.stores = this.state.stores.filter((s) => s.id !== id);
    if (this.state.activeId === id) {
      this.state.activeId = this.state.stores[0]?.id || null;
    }
    this.save();
  }
}

export class OpenWooClient {
  constructor(store, { fetchImpl = globalThis.fetch?.bind(globalThis), onUnauthorized = null } = {}) {
    this.store = store;
    this.fetch = fetchImpl;
    this.onUnauthorized = onUnauthorized;
  }

  static async createSession({ siteUrl, username, secret, remember = true, name = '', fetchImpl = globalThis.fetch?.bind(globalThis) }) {
    const normalized = normalizeStoreUrl(siteUrl);
    const endpoint = `${normalized}/wp-json/openwoo/v1/auth/session`;
    const authHeader = encodeBasic(username, secret);

    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': authHeader,
        'X-OpenWoo-Authorization': authHeader,
      },
      body: JSON.stringify({ remember }),
    });

    const data = await safeJson(res);
    if (!res.ok) {
      const err = new Error(data.message || `Connection failed (HTTP ${res.status})`);
      err.status = res.status;
      err.code = data.code;
      throw err;
    }

    const storeName = name || data.store?.name || new URL(normalized).host;
    return {
      id: `store_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name: storeName,
      siteUrl: normalized,
      token: data.token,
      expiresAt: data.expires_at,
      permissions: data.permissions || 'read',
      user: data.user || null,
      currency: data.store?.currency || 'USD',
      currencySymbol: data.store?.currency_symbol || '$',
      timezone: data.store?.timezone || 'UTC',
    };
  }

  async request(path, options = {}) {
    const url = `${this.store.siteUrl}/wp-json/openwoo/v1${path}`;
    const bearer = `Bearer ${this.store.token}`;
    const res = await this.fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': bearer,
        'X-OpenWoo-Authorization': bearer,
        ...(options.headers || {}),
      },
    });

    const data = await safeJson(res);
    if (!res.ok) {
      if (res.status === 401 && typeof this.onUnauthorized === 'function') {
        this.onUnauthorized(this.store);
      }
      const err = new Error(data.message || `Request failed (HTTP ${res.status})`);
      err.status = res.status;
      err.code = data.code;
      throw err;
    }
    return data;
  }

  logout() {
    return this.request('/auth/logout', { method: 'POST' });
  }

  capabilities() {
    return this.request('/capabilities');
  }

  dashboard({ after = '', before = '' } = {}) {
    const q = new URLSearchParams();
    if (after) q.set('after', after);
    if (before) q.set('before', before);
    const qs = q.toString();
    return this.request(`/dashboard${qs ? '?' + qs : ''}`);
  }

  listOrders({ page = 1, perPage = 20, status = 'any', search = '' } = {}) {
    const q = new URLSearchParams({ page: String(page), per_page: String(perPage), status });
    if (search) q.set('search', search);
    return this.request(`/orders?${q.toString()}`);
  }

  getOrder(id) {
    return this.request(`/orders/${id}`);
  }

  updateOrderStatus(id, status) {
    return this.request(`/orders/${id}/status`, {
      method: 'PUT',
      body: JSON.stringify({ status }),
    });
  }

  assignTracking(id, trackingNumber, carrier = 'canada_post') {
    return this.request(`/orders/${id}/tracking`, {
      method: 'POST',
      body: JSON.stringify({ tracking_number: trackingNumber, carrier }),
    });
  }

  getOrderNotes(id) {
    return this.request(`/orders/${id}/notes`);
  }

  addOrderNote(id, note, customerNote = false) {
    return this.request(`/orders/${id}/notes`, {
      method: 'POST',
      body: JSON.stringify({ note, customer_note: customerNote }),
    });
  }

  listProducts({ page = 1, perPage = 20, search = '' } = {}) {
    const q = new URLSearchParams({ page: String(page), per_page: String(perPage) });
    if (search) q.set('search', search);
    return this.request(`/products?${q.toString()}`);
  }

  getProduct(id) {
    return this.request(`/products/${id}`);
  }

  updateProduct(id, payload) {
    return this.request(`/products/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  listCustomers({ page = 1, perPage = 20, search = '' } = {}) {
    const q = new URLSearchParams({ page: String(page), per_page: String(perPage) });
    if (search) q.set('search', search);
    return this.request(`/customers?${q.toString()}`);
  }

  getCustomer(id) {
    return this.request(`/customers/${id}`);
  }
}

async function safeJson(res) {
  try {
    return await res.json();
  } catch {
    if (res.ok) {
      throw new Error('The store did not return valid JSON.');
    }
    return {};
  }
}
