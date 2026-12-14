import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNoopSoakTasks } from '../src/soak-runner.js';

test('noop soak tasks default to public sources and never send notifications', () => {
  const tasks = buildNoopSoakTasks(new Date('2026-09-01T00:00:00.000Z'));

  assert.deepEqual(tasks.map((task) => task.source.type), [
    'agent-reach:rss',
    'agent-reach:web',
  ]);
  assert.equal(tasks.every((task) => task.notification.channel === 'noop'), true);
  assert.equal(tasks.every((task) => task.profile === 'test'), true);
  assert.equal(tasks.some((task) => task.source.type.includes('xiaohongshu')), false);
});

test('noop soak tasks include Xiaohongshu only when targets are explicit', () => {
  const tasks = buildNoopSoakTasks(new Date('2026-09-01T00:00:00.000Z'), [
    'search:柔造码',
    'user:some-user-id',
  ]);

  assert.deepEqual(tasks.slice(-2).map((task) => task.source), [
    { type: 'agent-reach:xiaohongshu', target: 'search:柔造码' },
    { type: 'agent-reach:xiaohongshu', target: 'user:some-user-id' },
  ]);
  assert.equal(tasks.every((task) => task.notification.channel === 'noop'), true);
});
