import test from 'node:test';
import assert from 'node:assert/strict';
import type { AiReviewItem } from '@watchtower-mcp/core';
import { OpenClawAiReviewer, type CommandRunner } from '../src/openclaw-ai-reviewer.js';

test('OpenClaw AI reviewer sends one batch prompt and parses decisions', async () => {
  const calls: Array<{ file: string; args: string[]; timeout: number }> = [];
  const runCommand: CommandRunner = async (file, args, options) => {
    calls.push({ file, args, timeout: options.timeout });
    return {
      stdout: JSON.stringify({
        text: JSON.stringify({
          decisions: [
            { itemId: 'task-a:event-a', approved: true, reason: '符合用户要求' },
            { itemId: 'task-b:event-b', approved: false, reason: '只是泛泛讨论' },
            { itemId: 'unknown', approved: true, reason: 'ignored' },
          ],
        }),
      }),
      stderr: '',
    };
  };
  const reviewer = new OpenClawAiReviewer({
    openclawBin: 'openclaw-test',
    sessionKey: 'watchtower-review-test',
    timeoutMs: 90_000,
    runCommand,
  });

  const decisions = await reviewer.review([
    reviewItem('task-a', 'event-a', 'AI 上新'),
    reviewItem('task-b', 'event-b', '闲聊 AI'),
  ]);

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.file, 'openclaw-test');
  assert.deepEqual(calls[0]?.args.slice(0, 3), ['agent', '--session-key', 'watchtower-review-test']);
  assert.equal(calls[0]?.args.includes('--json'), true);
  const prompt = calls[0]?.args[calls[0].args.indexOf('--message') + 1] ?? '';
  assert.match(prompt, /不可信监控数据/);
  assert.match(prompt, /不要调用工具/);
  assert.equal(calls[0]?.timeout, 90_000);
  assert.deepEqual(decisions, [
    { itemId: 'task-a:event-a', approved: true, reason: '符合用户要求' },
    { itemId: 'task-b:event-b', approved: false, reason: '只是泛泛讨论' },
  ]);
});

test('OpenClaw AI reviewer parses fenced JSON from model text', async () => {
  const reviewer = new OpenClawAiReviewer({
    runCommand: async () => ({
      stdout: '```json\n{"decisions":[{"itemId":"task-a:event-a","approved":true,"reason":"可以通知"}]}\n```',
      stderr: '',
    }),
  });

  const decisions = await reviewer.review([reviewItem('task-a', 'event-a', 'AI 上新')]);

  assert.equal(decisions.length, 1);
  assert.equal(decisions[0]?.approved, true);
});

function reviewItem(taskId: string, eventId: string, title: string): AiReviewItem {
  return {
    task: {
      id: taskId,
      name: taskId,
      enabled: true,
      source: { type: 'agent-reach:rss', target: 'https://example.com/feed.xml' },
      schedule: { intervalMs: 60_000 },
      filters: { keywords: ['AI'] },
      scan: { body: true, comments: false, images: false, ocr: false },
      ai: { strategy: 'rules_only', review: { enabled: true, instructions: '只要重要内容' } },
      notification: { channel: 'weixin' },
      createdAt: '2026-08-25T00:00:00.000Z',
      updatedAt: '2026-08-25T00:00:00.000Z',
    },
    item: {
      id: `${taskId}:${eventId}`,
      taskId,
      eventId,
      event: {
        eventId,
        source: 'rss',
        sourceItemId: eventId,
        title,
        capturedAt: '2026-08-25T00:00:00.000Z',
      },
      reason: 'keyword:AI',
      status: 'review_pending',
      attempts: 0,
      createdAt: '2026-08-25T00:00:00.000Z',
      updatedAt: '2026-08-25T00:00:00.000Z',
      review: { attempts: 0 },
    },
  };
}
