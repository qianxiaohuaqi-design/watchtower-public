import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertSafeWebExposure, isLoopbackHost } from '../src/startup-safety.js';

test('treats local bind addresses as safe without auth', () => {
  for (const host of ['127.0.0.1', 'localhost', '::1', '[::1]', '']) {
    assert.equal(isLoopbackHost(host), true);
    assert.doesNotThrow(() => assertSafeWebExposure({ host, authRequired: false }));
  }
});

test('requires auth token when binding to non-loopback addresses', () => {
  for (const host of ['0.0.0.0', '192.168.1.8', 'watchtower.example.com']) {
    assert.equal(isLoopbackHost(host), false);
    assert.throws(
      () => assertSafeWebExposure({ host, authRequired: false }),
      /WATCHTOWER_WEB_TOKEN is required/,
    );
  }
});

test('requires Host allowlist when binding to non-loopback addresses', () => {
  assert.throws(
    () => assertSafeWebExposure({ host: '0.0.0.0', authRequired: true }),
    /WATCHTOWER_WEB_ALLOWED_HOSTS is required/,
  );
});

test('allows non-loopback bind addresses when auth and Host allowlist are enabled', () => {
  assert.doesNotThrow(() => assertSafeWebExposure({ host: '0.0.0.0', authRequired: true, allowedHostsConfigured: true }));
});
