import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatCommandError, OpenClawWeixinNotificationPort, previewOutbox, type CommandRunner } from '../src/index.js';
import type { OutboxItem } from '@watchtower-mcp/core';

test('formats outbox previews without URL query parameters', () => {
  const previews = previewOutbox([outboxItem()]);

  assert.equal(previews[0]?.url, 'https://www.xiaohongshu.com/explore/abc123');
  assert.match(previews[0]?.notificationText ?? '', /发现新的 Watchtower 监控结果/);
  assert.match(previews[0]?.notificationText ?? '', /标题：分享两张卡牌/);
  assert.doesNotMatch(previews[0]?.notificationText ?? '', /xsec_token/);
});

test('dry-run records OpenClaw command without sending', async () => {
  const port = new OpenClawWeixinNotificationPort({
    openclawBin: 'openclaw-test',
    accountId: 'account-1',
    target: 'target@im.wechat',
    dryRun: true,
  });

  await port.send([outboxItem()]);

  assert.equal(port.dryRunSends.length, 1);
  assert.deepEqual(port.dryRunSends[0]?.args.slice(0, 7), [
    'message',
    'send',
    '--channel',
    'openclaw-weixin',
    '--account',
    'account-1',
    '--target',
  ]);
  assert.equal(port.dryRunSends[0]?.args.includes('--json'), true);
});

test('custom notification template renders placeholders with scrubbed url', () => {
  const item = {
    ...outboxItem(),
    notification: {
      channel: 'weixin',
      template: '【{source}】{title}\n作者：{author}\n链接：{url}\n原因：{reason}\n日期：{publishedDate}',
    },
  };

  const preview = previewOutbox([item])[0];

  assert.equal(preview?.notificationText, [
    '【xiaohongshu】分享两张卡牌',
    '作者：自由海',
    '链接：https://www.xiaohongshu.com/explore/abc123',
    '原因：new_item',
    '日期：2026-08-21',
  ].join('\n'));
  assert.doesNotMatch(preview?.notificationText ?? '', /xsec_token/);
});

test('custom notification template can render images and extracted code', () => {
  const item = {
    ...outboxItem(),
    notification: {
      channel: 'weixin',
      template: '作者：{author}\n\n链接：{url}\n\n码：{extractedCode}\n\n图：{firstImage}',
      deliveryMode: 'split_blocks' as const,
    },
    event: {
      ...outboxItem().event,
      body: '今天的柔造码：ABC_123，先到先得',
      imageUrls: ['https://images.example.com/a.png?token=secret'],
    },
  };

  const preview = previewOutbox([item])[0];

  assert.deepEqual(preview?.notificationMessages, [
    '作者：自由海',
    '链接：https://www.xiaohongshu.com/explore/abc123',
    '码：ABC_123',
    '图：https://images.example.com/a.png',
  ]);
});

test('split block delivery mode previews multiple messages', () => {
  const item = {
    ...outboxItem(),
    notification: {
      channel: 'weixin',
      deliveryMode: 'split_blocks' as const,
      template: '标题：{title}\n\n链接：{url}',
    },
  };

  const preview = previewOutbox([item])[0];

  assert.deepEqual(preview?.notificationMessages, [
    '标题：分享两张卡牌',
    '链接：https://www.xiaohongshu.com/explore/abc123',
  ]);
});

test('real mode delegates to command runner', async () => {
  const calls: Array<{ file: string; args: string[] }> = [];
  const runner: CommandRunner = async (file, args) => {
    calls.push({ file, args });
    return { stdout: '{}', stderr: '' };
  };
  const port = new OpenClawWeixinNotificationPort({
    openclawBin: 'openclaw-test',
    accountId: 'account-1',
    target: 'target@im.wechat',
    dryRun: false,
    runner,
  });

  await port.send([outboxItem()]);

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.file, 'openclaw-test');
  assert.match(calls[0]?.args.join('\n') ?? '', /分享两张卡牌/);
});

test('split block delivery mode sends each block separately', async () => {
  const calls: Array<{ file: string; args: string[] }> = [];
  const runner: CommandRunner = async (file, args) => {
    calls.push({ file, args });
    return { stdout: '{}', stderr: '' };
  };
  const port = new OpenClawWeixinNotificationPort({
    openclawBin: 'openclaw-test',
    accountId: 'account-1',
    target: 'target@im.wechat',
    dryRun: false,
    runner,
  });

  await port.send([{
    ...outboxItem(),
    notification: {
      channel: 'weixin',
      deliveryMode: 'split_blocks',
      template: '第一段：{title}\n\n第二段：{url}',
    },
  }]);

  assert.equal(calls.length, 2);
  assert.match(calls[0]?.args.join('\n') ?? '', /第一段：分享两张卡牌/);
  assert.match(calls[1]?.args.join('\n') ?? '', /第二段：https:\/\/www\.xiaohongshu\.com\/explore\/abc123/);
});

test('split block delivery records sent blocks so retry skips them', async () => {
  const calls: Array<{ file: string; args: string[] }> = [];
  let callCount = 0;
  const runner: CommandRunner = async (file, args) => {
    calls.push({ file, args });
    callCount += 1;
    if (callCount === 2) throw new Error('second block failed');
    return { stdout: '{}', stderr: '' };
  };
  const port = new OpenClawWeixinNotificationPort({
    openclawBin: 'openclaw-test',
    accountId: 'account-1',
    target: 'target@im.wechat',
    dryRun: false,
    runner,
  });
  const item: OutboxItem = {
    ...outboxItem(),
    notification: {
      channel: 'weixin',
      deliveryMode: 'split_blocks',
      template: '第一段：{title}\n\n第二段：{url}',
    },
  };

  const first = await port.sendWithResults([item]);
  const retry = await port.sendWithResults([{
    ...item,
    delivery: { sentMessageIndexes: first.items[0]?.sentMessageIndexes },
  }]);

  assert.equal(first.items[0]?.ok, false);
  assert.deepEqual(first.items[0]?.sentMessageIndexes, [0]);
  assert.equal(retry.items[0]?.ok, true);
  assert.deepEqual(retry.items[0]?.sentMessageIndexes, [0, 1]);
  assert.equal(calls.length, 3);
  assert.match(calls[0]?.args.join('\n') ?? '', /第一段：分享两张卡牌/);
  assert.match(calls[2]?.args.join('\n') ?? '', /第二段：https:\/\/www\.xiaohongshu\.com\/explore\/abc123/);
});

test('real mode preserves exact Weixin target casing from context token cache', async () => {
  const calls: Array<{ file: string; args: string[] }> = [];
  const runner: CommandRunner = async (file, args) => {
    calls.push({ file, args });
    return { stdout: '{}', stderr: '' };
  };
  const contextTokenFile = contextTokenCache({ 'AbC123@im.wechat': 'token' });
  const port = new OpenClawWeixinNotificationPort({
    openclawBin: 'openclaw-test',
    accountId: 'account-1',
    target: 'abc123@im.wechat',
    contextTokenFile,
    dryRun: false,
    runner,
  });

  await port.send([outboxItem()]);

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.args[calls[0].args.indexOf('--target') + 1], 'AbC123@im.wechat');
});

test('real mode strips user prefix before resolving Weixin target casing', async () => {
  const calls: Array<{ file: string; args: string[] }> = [];
  const runner: CommandRunner = async (file, args) => {
    calls.push({ file, args });
    return { stdout: '{}', stderr: '' };
  };
  const contextTokenFile = contextTokenCache({ 'AbC123@im.wechat': 'token' });
  const port = new OpenClawWeixinNotificationPort({
    openclawBin: 'openclaw-test',
    accountId: 'account-1',
    target: 'user:abc123@im.wechat',
    contextTokenFile,
    dryRun: false,
    runner,
  });

  await port.send([outboxItem()]);

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.args[calls[0].args.indexOf('--target') + 1], 'AbC123@im.wechat');
});

test('formats OpenClaw command failures with process details', () => {
  const error = Object.assign(new Error('Command failed with a very long message'), {
    signal: 'SIGTERM',
    killed: true,
    stdout: '',
    stderr: 'prepare failed',
  });

  assert.equal(
    formatCommandError(error),
    'signal=SIGTERM; killed=true; stderr=prepare failed; message=Command failed with a very long message',
  );
});

function outboxItem(): OutboxItem {
  return {
    id: 'task:event',
    taskId: 'task',
    eventId: 'event',
    reason: 'new_item',
    status: 'pending',
    attempts: 0,
    createdAt: '2026-08-22T00:00:00.000Z',
    updatedAt: '2026-08-22T00:00:00.000Z',
    event: {
      eventId: 'event',
      source: 'xiaohongshu',
      sourceItemId: 'abc123',
      title: '分享两张卡牌',
      author: '自由海',
      url: 'https://www.xiaohongshu.com/explore/abc123?xsec_token=secret',
      publishedAt: '2026-08-21T00:00:00.000Z',
      capturedAt: '2026-08-22T00:00:00.000Z',
    },
  };
}

function contextTokenCache(tokens: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'watchtower-weixin-token-'));
  const file = join(dir, 'tokens.json');
  writeFileSync(file, JSON.stringify(tokens), 'utf8');
  return file;
}
