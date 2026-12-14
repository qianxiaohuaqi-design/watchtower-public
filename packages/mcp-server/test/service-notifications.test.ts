import test from 'node:test';
import assert from 'node:assert/strict';
import { createServiceNotificationSetup } from '../src/service-notifications.js';

test('service notification setup disables auto flush unless real send gate is fully open', () => {
  const missingRealGate = createServiceNotificationSetup({
    allowRealNotifications: false,
    env: {
      WATCHTOWER_WEIXIN_ACCOUNT: 'account',
      WATCHTOWER_WEIXIN_TARGET: 'target',
      WATCHTOWER_WEIXIN_DRY_RUN: '0',
    },
  });
  assert.equal(missingRealGate.notificationPort, undefined);
  assert.equal(missingRealGate.autoFlushNotifications, false);
  assert.equal(missingRealGate.weixinNotificationsConfigured, false);

  const dryRunStillEnabled = createServiceNotificationSetup({
    allowRealNotifications: true,
    env: {
      WATCHTOWER_WEIXIN_ACCOUNT: 'account',
      WATCHTOWER_WEIXIN_TARGET: 'target',
      WATCHTOWER_WEIXIN_DRY_RUN: '1',
    },
  });
  assert.equal(dryRunStillEnabled.notificationPort, undefined);
  assert.equal(dryRunStillEnabled.autoFlushNotifications, false);
  assert.equal(dryRunStillEnabled.weixinNotificationsConfigured, false);
});

test('service notification setup requires explicit WeChat account and target', () => {
  const setup = createServiceNotificationSetup({
    allowRealNotifications: true,
    env: {
      WATCHTOWER_WEIXIN_DRY_RUN: '0',
    },
  });

  assert.equal(setup.notificationPort, undefined);
  assert.equal(setup.autoFlushNotifications, false);
  assert.equal(setup.weixinNotificationsConfigured, false);
  assert.match(setup.reason ?? '', /account and target/);
});

test('service notification setup enables auto flush only after both switches and explicit route', () => {
  const setup = createServiceNotificationSetup({
    allowRealNotifications: true,
    env: {
      WATCHTOWER_WEIXIN_ACCOUNT: 'account',
      WATCHTOWER_WEIXIN_TARGET: 'target',
      WATCHTOWER_WEIXIN_DRY_RUN: '0',
    },
  });

  assert.ok(setup.notificationPort);
  assert.equal(setup.autoFlushNotifications, true);
  assert.equal(setup.weixinNotificationsConfigured, true);
});
