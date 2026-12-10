import test from 'node:test';
import assert from 'node:assert/strict';
import { wordpressAdminLinks } from '../js/setup.js';

test('builds both admin links for a WordPress subdirectory or admin address', () => {
  for (const input of ['shop.example.com/wordpress', 'https://shop.example.com/wordpress/wp-admin/']) {
    assert.deepEqual(wordpressAdminLinks(input), {
      companion: 'https://shop.example.com/wordpress/wp-admin/admin.php?page=openwoo-companion',
      woocommerce: 'https://shop.example.com/wordpress/wp-admin/admin.php?page=wc-settings&tab=advanced&section=keys',
    });
  }
});

test('does not generate admin links from URLs with credentials or unsafe schemes', () => {
  for (const input of [
    'https://user:password@shop.example.com',
    'https://shop.example.com/?secret=example',
    'http://shop.example.com',
    'javascript:alert(1)',
    '//shop.example.com',
    'https://shop.example.com\\another.example.com',
  ]) {
    assert.throws(() => wordpressAdminLinks(input), input);
  }
});
