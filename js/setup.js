import { normalizeStoreUrl } from './parser.js';

export function wordpressAdminLinks(input) {
  const site = input.trim();
  if (!site || site.includes('\\') || site.startsWith('/')) throw new Error('Invalid site address');
  const withProtocol = /^https?:\/\//i.test(site) ? site : `https://${site}`;
  const base = normalizeStoreUrl(withProtocol);
  const url = new URL(base);
  url.pathname = url.pathname
    .replace(/\/wp-(?:admin|login\.php)(?:\/.*)?$/i, '')
    .replace(/\/$/, '') + '/wp-admin/admin.php';
  url.search = 'page=openwoo-companion';
  const companion = url.href;
  url.search = 'page=wc-settings&tab=advanced&section=keys';
  return { companion, woocommerce: url.href };
}

if (typeof document !== 'undefined') {
  const form = document.getElementById('setup-form');
  const input = document.getElementById('setup-url');
  const error = document.getElementById('setup-error');
  const companion = document.getElementById('setup-companion');
  const woocommerce = document.getElementById('setup-woocommerce');
  document.getElementById('setup-origin').textContent = location.origin;

  input.addEventListener('input', () => {
    error.hidden = true;
    input.removeAttribute('aria-invalid');
    companion.hidden = true;
    woocommerce.hidden = true;
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    try {
      const links = wordpressAdminLinks(input.value);
      companion.href = links.companion;
      woocommerce.href = links.woocommerce;
      companion.hidden = false;
      woocommerce.hidden = false;
      companion.focus();
    } catch {
      input.setAttribute('aria-invalid', 'true');
      error.textContent = 'Enter your WordPress site address, such as shop.example.com.';
      error.hidden = false;
      input.focus();
    }
  });
}
