import test from 'node:test';
import assert from 'node:assert/strict';
import type { OutboxItem } from '@watchtower-mcp/core';
import {
  BarkNotificationProvider,
  CompositeNotificationPort,
  InAppNotificationProvider,
  isSafePublicUrl,
  OpenClawWeixinNotificationPort,
  WebhookNotificationProvider,
} from '../src/index.js';

function createDummyOutboxItem(overrides: Partial<OutboxItem> = {}): OutboxItem {
  return {
    id: 'outbox-1',
    taskId: 'task-1',
    eventId: 'event-1',
    reason: '命中关键词 [AI]',
    status: 'pending',
    attempts: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    event: {
      eventId: 'event-1',
      source: 'bilibili',
      sourceItemId: 'BV1xx411c7mD',
      title: '从零搭建 AI 智能体工作流',
      author: '硬核老王',
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      capturedAt: new Date().toISOString(),
      publishedAt: '2026-09-01T10:00:00Z',
    },
    ...overrides,
  };
}

test('isSafePublicUrl blocks private networks and allows public urls', () => {
  // 拦截本地与内网
  assert.equal(isSafePublicUrl('http://127.0.0.1:8080/hook').ok, false);
  assert.equal(isSafePublicUrl('http://localhost:3000/hook').ok, false);
  assert.equal(isSafePublicUrl('http://10.0.1.5/notify').ok, false);
  assert.equal(isSafePublicUrl('https://192.168.1.100/webhook').ok, false);
  assert.equal(isSafePublicUrl('http://172.20.0.1:9000/api').ok, false);
  assert.equal(isSafePublicUrl('http://169.254.169.254/latest/meta-data').ok, false);

  // 允许公网地址
  assert.equal(isSafePublicUrl('https://open.feishu.cn/open-apis/bot/v2/hook/xyz').ok, true);
  assert.equal(isSafePublicUrl('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc').ok, true);
  assert.equal(isSafePublicUrl('https://api.day.app/push').ok, true);
});

test('InAppNotificationProvider manages in-memory unread messages', async () => {
  const provider = new InAppNotificationProvider('in_app', 10);
  assert.equal(provider.isConfigured(), true);
  assert.equal(provider.getUnreadCount(), 0);

  const res = await provider.sendItem(createDummyOutboxItem());
  assert.equal(res.ok, true);
  assert.equal(provider.getUnreadCount(), 1);

  const list = provider.list();
  assert.equal(list.length, 1);
  assert.equal(list[0]?.title, '从零搭建 AI 智能体工作流');
  assert.equal(list[0]?.read, false);

  // 标记已读
  provider.markAsRead(list[0]!.id);
  assert.equal(provider.getUnreadCount(), 0);
});

test('WebhookNotificationProvider validates configuration and blocks SSRF', async () => {
  const provider = new WebhookNotificationProvider('webhook');
  assert.equal(provider.isConfigured(), false);

  const unconfiguredRes = await provider.sendItem(createDummyOutboxItem());
  assert.equal(unconfiguredRes.ok, false);
  assert.match(unconfiguredRes.error ?? '', /未配置/);

  // 配置了内网 URL
  provider.updateOptions({ url: 'http://127.0.0.1:8000/test' });
  assert.equal(provider.isConfigured(), true);

  const ssrfRes = await provider.sendItem(createDummyOutboxItem());
  assert.equal(ssrfRes.ok, false);
  assert.match(ssrfRes.error ?? '', /SSRF/);
});

test('BarkNotificationProvider requires device key and validates server url', async () => {
  const provider = new BarkNotificationProvider('bark');
  assert.equal(provider.isConfigured(), false);

  const unconfigured = await provider.sendItem(createDummyOutboxItem());
  assert.equal(unconfigured.ok, false);
  assert.match(unconfigured.error ?? '', /DeviceKey 未配置/);

  // 配置内网服务器
  provider.updateOptions({ deviceKey: 'test-key', serverUrl: 'http://192.168.1.1' });
  assert.equal(provider.isConfigured(), true);

  const ssrfRes = await provider.sendItem(createDummyOutboxItem());
  assert.equal(ssrfRes.ok, false);
  assert.match(ssrfRes.error ?? '', /Bark 服务器地址不合法/);
});

test('CompositeNotificationPort routes items to matched providers and handles noop', async () => {
  const inApp = new InAppNotificationProvider('in_app');
  const composite = new CompositeNotificationPort({
    defaultChannel: 'in_app',
    providers: [inApp],
  });

  // 1) 走 in_app 渠道
  const itemInApp = createDummyOutboxItem({
    id: 'item-1',
    notification: { channel: 'in_app' },
  });
  const reportInApp = await composite.sendWithResults([itemInApp]);
  assert.equal(reportInApp.items[0]?.ok, true);
  assert.equal(inApp.getUnreadCount(), 1);

  // 2) 走 noop 渠道：静默成功
  const itemNoop = createDummyOutboxItem({
    id: 'item-2',
    notification: { channel: 'noop' },
  });
  const reportNoop = await composite.sendWithResults([itemNoop]);
  assert.equal(reportNoop.items[0]?.ok, true);

  // 3) 走未知未配置渠道：报错
  const itemUnknown = createDummyOutboxItem({
    id: 'item-3',
    notification: { channel: 'telegram_custom' },
  });
  const reportUnknown = await composite.sendWithResults([itemUnknown]);
  assert.equal(reportUnknown.items[0]?.ok, false);
  assert.match(reportUnknown.items[0]?.error ?? '', /未找到通知渠道/);

  // 4) 注册微信 Legacy Provider 协同
  const weixinProvider = new OpenClawWeixinNotificationPort({
    accountId: 'wx-acc',
    target: 'wx-target',
    dryRun: true,
  });
  composite.registerProvider(weixinProvider);

  const itemWeixin = createDummyOutboxItem({
    id: 'item-4',
    notification: { channel: 'weixin' },
  });
  const reportWeixin = await composite.sendWithResults([itemWeixin]);
  assert.equal(reportWeixin.items[0]?.ok, true);
  assert.equal(weixinProvider.dryRunSends.length, 1);
});
