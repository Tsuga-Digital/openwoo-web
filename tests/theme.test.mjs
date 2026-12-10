import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../js/theme.js', import.meta.url), 'utf8');

test('appearance controls restore, persist, and follow changes in other tabs or device settings', () => {
  const key = 'openwoo_theme';
  const values = new Map([[key, 'light']]);
  const [system, light, dark] = ['', 'light', 'dark'].map((value) => Object.assign(new EventTarget(), { value }));
  const select = new EventTarget();
  const toggle = Object.assign(new EventTarget(), {
    hidden: true,
    attributes: new Map(),
    setAttribute(name, value) { this.attributes.set(name, String(value)); },
  });
  const device = Object.assign(new EventTarget(), { matches: true });
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), {
    documentElement: { dataset: {} },
    querySelector: (selector) => selector === '[data-theme-switch]' ? toggle : null,
    querySelectorAll: (selector) => selector === '[data-theme-select]' ? [select] : [system, light, dark],
  });
  const storage = {
    getItem: (name) => values.get(name),
    setItem: (name, value) => values.set(name, value),
    removeItem: (name) => values.delete(name),
  };

  runInNewContext(source, { document, window, localStorage: storage, matchMedia: () => device });
  document.dispatchEvent(new Event('DOMContentLoaded'));
  assert.equal(document.documentElement.dataset.theme, 'light');
  assert.deepEqual([system.checked, light.checked, dark.checked, select.value], [false, true, false, 'light']);
  assert.equal(toggle.hidden, false);
  assert.equal(toggle.attributes.get('aria-checked'), 'false');

  dark.dispatchEvent(new Event('change'));
  assert.equal(storage.getItem(key), 'dark');
  assert.equal(document.documentElement.dataset.theme, 'dark');
  assert.deepEqual([system.checked, light.checked, dark.checked, select.value], [false, false, true, 'dark']);
  assert.equal(toggle.attributes.get('aria-checked'), 'true');

  system.dispatchEvent(new Event('change'));
  assert.equal(storage.getItem(key), undefined);
  assert.equal(document.documentElement.dataset.theme, 'dark');
  device.matches = false;
  device.dispatchEvent(new Event('change'));
  assert.equal(document.documentElement.dataset.theme, 'light');
  assert.deepEqual([system.checked, light.checked, dark.checked, select.value], [true, false, false, '']);
  assert.equal(toggle.attributes.get('aria-checked'), 'false');

  toggle.dispatchEvent(new Event('click'));
  assert.equal(storage.getItem(key), 'dark');
  assert.equal(document.documentElement.dataset.theme, 'dark');
  assert.equal(toggle.attributes.get('aria-checked'), 'true');
  assert.deepEqual([system.checked, light.checked, dark.checked, select.value], [false, false, true, 'dark']);

  toggle.dispatchEvent(new Event('click'));
  assert.equal(storage.getItem(key), 'light');
  assert.equal(document.documentElement.dataset.theme, 'light');
  assert.equal(toggle.attributes.get('aria-checked'), 'false');
  assert.deepEqual([system.checked, light.checked, dark.checked, select.value], [false, true, false, 'light']);

  storage.setItem(key, 'dark');
  window.dispatchEvent(Object.assign(new Event('storage'), { key }));
  assert.equal(document.documentElement.dataset.theme, 'dark');
  assert.deepEqual([system.checked, light.checked, dark.checked, select.value], [false, false, true, 'dark']);
  assert.equal(toggle.attributes.get('aria-checked'), 'true');

  select.value = 'light';
  select.dispatchEvent(new Event('change'));
  assert.equal(storage.getItem(key), 'light');
  assert.equal(document.documentElement.dataset.theme, 'light');
  assert.equal(light.checked, true);
});
