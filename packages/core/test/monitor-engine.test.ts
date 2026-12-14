import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  type AiReviewItem,
  type AiReviewer,
  EMPTY_MONITOR_STATE,
  JsonFileStore,
  MonitorEngine,
  type MonitorTask,
  type NormalizedEvent,
  type NotificationPort,
  type OutboxItem,
  type SourceAdapter,
  type TaskFile,
} from '../src/index.js';

test('first run establishes baseline without outbox', async () => {
  const fixture = await createFixture([event('old-1', '旧柔造码')]);
  const result = await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.status, 'ok');
  assert.equal(result.baselineAdded, 1);
  assert.equal(result.queued, 0);
  assert.deepEqual(state.taskRuns['task-1']?.seenEventIds, ['old-1']);
  assert.equal(state.taskRuns['task-1']?.outbox.length, 0);
  await fixture.cleanup();
});

test('new matching event is queued after baseline', async () => {
  const fixture = await createFixture([event('old-1', '旧柔造码')]);
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('old-1', '旧柔造码'), event('new-1', '新的柔造码 RZF123')];

  const result = await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.queued, 1);
  assert.equal(state.taskRuns['task-1']?.outbox.length, 1);
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.reason, 'keyword:柔造码');
  await fixture.cleanup();
});

test('duplicate matching event is not queued twice', async () => {
  const fixture = await createFixture([]);
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('new-1', '新的柔造码')];
  await fixture.engine.runOnce('task-1');
  await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(state.taskRuns['task-1']?.outbox.length, 1);
  assert.deepEqual(state.taskRuns['task-1']?.notifiedEventKeys, ['task-1:new-1']);
  await fixture.cleanup();
});

test('auto flush can wait until enough pending results accumulate', async () => {
  const fixture = await createFixture([event('old-1', '旧柔造码')], {
    notification: {
      channel: 'weixin',
      target: 'me',
      messageBatch: { mode: 'count', count: 2 },
    },
  }, { autoFlushNotifications: true });
  await fixture.engine.runOnce('task-1');

  fixture.adapter.events = [event('old-1', '旧柔造码'), event('new-1', '第一条柔造码')];
  const first = await fixture.engine.runOnce('task-1');
  assert.equal(first.queued, 1);
  assert.equal(first.delivered, 0);
  assert.equal(fixture.notification.sent.length, 0);

  fixture.adapter.events = [
    event('old-1', '旧柔造码'),
    event('new-1', '第一条柔造码'),
    event('new-2', '第二条柔造码'),
  ];
  const second = await fixture.engine.runOnce('task-1');
  assert.equal(second.queued, 1);
  assert.equal(second.delivered, 2);
  assert.deepEqual(fixture.notification.sent.map((item) => item.eventId), ['new-1', 'new-2']);
  await fixture.cleanup();
});

test('auto flush immediate mode sends every pending result without batching delay', async () => {
  const fixture = await createFixture([event('old-1', '旧柔造码')], {
    notification: {
      channel: 'weixin',
      target: 'me',
      messageBatch: { mode: 'immediate' },
    },
  }, { autoFlushNotifications: true });
  await fixture.engine.runOnce('task-1');

  fixture.adapter.events = [
    event('old-1', '旧柔造码'),
    event('new-1', '第一条柔造码'),
    event('new-2', '第二条柔造码'),
  ];
  const result = await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.queued, 2);
  assert.equal(result.delivered, 2);
  assert.deepEqual(fixture.notification.sent.map((item) => item.eventId), ['new-1', 'new-2']);
  assert.equal(state.taskRuns['task-1']?.outbox.length, 0);
  await fixture.cleanup();
});

test('auto flush time window waits until the oldest pending result reaches the window', async () => {
  let current = new Date('2026-08-21T00:00:00.000Z');
  const fixture = await createFixture([event('old-1', '旧柔造码')], {
    notification: {
      channel: 'weixin',
      target: 'me',
      messageBatch: { mode: 'time_window', windowMs: 60_000 },
    },
  }, {
    autoFlushNotifications: true,
    now: () => current,
  });
  await fixture.engine.runOnce('task-1');

  fixture.adapter.events = [event('old-1', '旧柔造码'), event('new-1', '第一条柔造码')];
  const first = await fixture.engine.runOnce('task-1');
  assert.equal(first.queued, 1);
  assert.equal(first.delivered, 0);
  assert.equal(fixture.notification.sent.length, 0);

  current = new Date('2026-08-21T00:00:30.000Z');
  const tooEarly = await fixture.engine.runOnce('task-1');
  assert.equal(tooEarly.queued, 0);
  assert.equal(tooEarly.delivered, 0);

  current = new Date('2026-08-21T00:01:01.000Z');
  const due = await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(due.queued, 0);
  assert.equal(due.delivered, 1);
  assert.deepEqual(fixture.notification.sent.map((item) => item.eventId), ['new-1']);
  assert.equal(state.taskRuns['task-1']?.outbox.length, 0);
  await fixture.cleanup();
});

test('non matching event is seen but not queued', async () => {
  const fixture = await createFixture([]);
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('new-1', '普通更新')];

  const result = await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.queued, 0);
  assert.deepEqual(state.taskRuns['task-1']?.seenEventIds, ['new-1']);
  assert.equal(state.taskRuns['task-1']?.outbox.length, 0);
  await fixture.cleanup();
});

test('ai_on_suspect sends only rule-matching items to AI review', async () => {
  const fixture = await createFixture([event('old-1', '旧柔造码')], {
    ai: { strategy: 'ai_on_suspect' },
  });
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [
    event('old-1', '旧柔造码'),
    event('new-match', '新的柔造码 RZF123'),
    event('new-ignore', '普通更新'),
  ];

  const result = await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();
  const outbox = state.taskRuns['task-1']?.outbox ?? [];

  assert.equal(result.queued, 1);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0]?.eventId, 'new-match');
  assert.equal(outbox[0]?.status, 'review_pending');
  assert.equal(outbox[0]?.reason, 'keyword:柔造码');
  assert.deepEqual(state.taskRuns['task-1']?.seenEventIds.sort(), ['new-ignore', 'new-match', 'old-1'].sort());
  await fixture.cleanup();
});

test('ai_on_new_item sends every new item to AI review before rules', async () => {
  const fixture = await createFixture([event('old-1', '旧柔造码')], {
    ai: { strategy: 'ai_on_new_item' },
  });
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('old-1', '旧柔造码'), event('new-1', '普通更新')];

  const result = await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();
  const outbox = state.taskRuns['task-1']?.outbox ?? [];

  assert.equal(result.queued, 1);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0]?.eventId, 'new-1');
  assert.equal(outbox[0]?.status, 'review_pending');
  assert.equal(outbox[0]?.reason, 'ai_on_new_item');
  await fixture.cleanup();
});

test('snapshot monitors compare against last fingerprint instead of permanent seen history', async () => {
  const fixture = await createFixture([snapshotEvent('fingerprint-a', 'Product\nPrice: 99')], {
    source: { type: 'fake', target: 'https://example.com/product' },
    filters: { keywords: ['Price'] },
  });
  await fixture.engine.runOnce('task-1');

  fixture.adapter.events = [snapshotEvent('fingerprint-b', 'Product\nPrice: 88')];
  const changed = await fixture.engine.runOnce('task-1');
  let state = await fixture.stateStore.load();

  assert.equal(changed.queued, 1);
  assert.equal(state.taskRuns['task-1']?.monitorRuns?.['default']?.mode, 'snapshot');
  assert.equal(state.taskRuns['task-1']?.monitorRuns?.['default']?.lastFingerprint, 'fingerprint-b');
  assert.deepEqual(state.taskRuns['task-1']?.seenEventIds, ['fingerprint-b']);

  fixture.adapter.events = [snapshotEvent('fingerprint-a', 'Product\nPrice: 99')];
  const reverted = await fixture.engine.runOnce('task-1');
  state = await fixture.stateStore.load();

  assert.equal(reverted.queued, 1);
  assert.deepEqual(state.taskRuns['task-1']?.outbox.map((item) => item.eventId), [
    'web:fingerprint-b',
    'web:fingerprint-a',
  ]);
  assert.equal(new Set(state.taskRuns['task-1']?.outbox.map((item) => item.id)).size, 2);
  assert.equal(state.taskRuns['task-1']?.monitorRuns?.['default']?.lastFingerprint, 'fingerprint-a');
  await fixture.cleanup();
});

test('one task can fetch and filter multiple monitor items', async () => {
  const fixture = await createFixture([], {
    monitors: [
      { id: 'keyword-monitor', type: 'fake', target: 'search:柔造码', filters: { keywords: ['柔造码'] } },
      { id: 'user-monitor', type: 'fake', target: 'user:1588594112', filters: { keywords: ['福利'] } },
    ],
  });
  const targeted = new TargetedSourceAdapter({
    'search:柔造码': [event('old-search', '旧柔造码')],
    'user:1588594112': [event('old-user', '旧福利')],
  });
  fixture.engine = new MonitorEngine({
    taskStore: fixture.taskStore,
    stateStore: fixture.stateStore,
    adapters: { fake: targeted },
    notificationPort: fixture.notification,
    now: () => new Date('2026-08-21T00:00:00.000Z'),
  });

  await fixture.engine.runOnce('task-1');
  targeted.eventsByTarget = {
    'search:柔造码': [event('old-search', '旧柔造码'), event('new-search', '新的柔造码')],
    'user:1588594112': [event('old-user', '旧福利'), event('new-user', '新的福利'), event('ignored-user', '普通更新')],
  };

  const result = await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.fetched, 5);
  assert.equal(result.queued, 2);
  assert.deepEqual(state.taskRuns['task-1']?.outbox.map((item) => item.eventId), ['new-search', 'new-user']);
  assert.deepEqual(state.taskRuns['task-1']?.outbox.map((item) => item.reason), ['keyword:柔造码', 'keyword:福利']);
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.event.metadata?.monitorId, 'keyword-monitor');
  await fixture.cleanup();
});

test('newly added monitor item establishes its own baseline without queuing history', async () => {
  const fixture = await createFixture([], {
    monitors: [
      { id: 'search-monitor', type: 'fake', target: 'search:柔造码', filters: { keywords: ['柔造码'] } },
    ],
  });
  const targeted = new TargetedSourceAdapter({
    'search:柔造码': [event('old-search', '旧柔造码')],
  });
  fixture.engine = new MonitorEngine({
    taskStore: fixture.taskStore,
    stateStore: fixture.stateStore,
    adapters: { fake: targeted },
    notificationPort: fixture.notification,
    now: () => new Date('2026-08-21T00:00:00.000Z'),
  });

  await fixture.engine.runOnce('task-1');
  const taskFile = await fixture.taskStore.load();
  taskFile.tasks = taskFile.tasks.map((task) => ({
    ...task,
    monitors: [
      { id: 'search-monitor', type: 'fake', target: 'search:柔造码', filters: { keywords: ['柔造码'] } },
      { id: 'user-monitor', type: 'fake', target: 'user:1588594112', filters: { keywords: ['福利'] } },
    ],
  }));
  await fixture.taskStore.save(taskFile);
  targeted.eventsByTarget = {
    'search:柔造码': [event('old-search', '旧柔造码'), event('new-search', '新的柔造码')],
    'user:1588594112': [event('old-user-1', '旧福利'), event('old-user-2', '历史福利')],
  };

  const result = await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.baselineAdded, 2);
  assert.equal(result.queued, 1);
  assert.deepEqual(state.taskRuns['task-1']?.outbox.map((item) => item.eventId), ['new-search']);
  assert.equal(state.taskRuns['task-1']?.monitorRuns?.['search-monitor']?.baselineEstablished, true);
  assert.equal(state.taskRuns['task-1']?.monitorRuns?.['user-monitor']?.baselineEstablished, true);
  assert.deepEqual(state.taskRuns['task-1']?.monitorRuns?.['user-monitor']?.seenEventIds, ['old-user-1', 'old-user-2']);
  await fixture.cleanup();
});

test('duplicate event from multiple monitors can match a later monitor', async () => {
  const fixture = await createFixture([], {
    monitors: [
      { id: 'keyword-monitor', type: 'fake', target: 'search:柔造码', filters: { keywords: ['柔造码'] } },
      { id: 'user-monitor', type: 'fake', target: 'user:1588594112', filters: { keywords: ['福利'] } },
    ],
  });
  const targeted = new TargetedSourceAdapter({
    'search:柔造码': [event('old', '旧柔造码')],
    'user:1588594112': [event('old', '旧福利')],
  });
  fixture.engine = new MonitorEngine({
    taskStore: fixture.taskStore,
    stateStore: fixture.stateStore,
    adapters: { fake: targeted },
    notificationPort: fixture.notification,
    now: () => new Date('2026-08-21T00:00:00.000Z'),
  });

  await fixture.engine.runOnce('task-1');
  targeted.eventsByTarget = {
    'search:柔造码': [event('same-note', '普通更新')],
    'user:1588594112': [event('same-note', '新的福利')],
  };

  const result = await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.queued, 1);
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.eventId, 'same-note');
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.reason, 'keyword:福利');
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.event.metadata?.monitorId, 'user-monitor');
  await fixture.cleanup();
});

test('multiple monitor items run sequentially and tolerate partial failures after baseline', async () => {
  const fixture = await createFixture([], {
    monitors: [
      { id: 'keyword-monitor', type: 'fake', target: 'search:柔造码', filters: { keywords: ['柔造码'] } },
      { id: 'failing-monitor', type: 'fake', target: 'user:broken', filters: { keywords: ['福利'] } },
      { id: 'user-monitor', type: 'fake', target: 'user:ok', filters: { keywords: ['福利'] } },
    ],
  });
  const calls: string[] = [];
  const targeted = new TargetedSourceAdapter({
    'search:柔造码': [event('old-search', '旧柔造码')],
    'failing-monitor': [event('unused', 'unused')],
    'user:ok': [event('old-user', '旧福利')],
  }, calls);
  fixture.engine = new MonitorEngine({
    taskStore: fixture.taskStore,
    stateStore: fixture.stateStore,
    adapters: { fake: targeted },
    notificationPort: fixture.notification,
    now: () => new Date('2026-08-21T00:00:00.000Z'),
  });

  await fixture.engine.runOnce('task-1');
  targeted.eventsByTarget = {
    'search:柔造码': [event('old-search', '旧柔造码'), event('new-search', '新的柔造码')],
    'user:broken': new Error('login wall'),
    'user:ok': [event('old-user', '旧福利'), event('new-user', '新的福利')],
  };

  const result = await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.status, 'ok');
  assert.equal(result.fetched, 4);
  assert.equal(result.queued, 2);
  assert.match(result.error ?? '', /部分监控项读取失败/);
  assert.deepEqual(calls.slice(-3), ['search:柔造码', 'user:broken', 'user:ok']);
  assert.deepEqual(state.taskRuns['task-1']?.outbox.map((item) => item.eventId), ['new-search', 'new-user']);
  await fixture.cleanup();
});

test('disabled task is skipped', async () => {
  const fixture = await createFixture([event('new-1', '柔造码')], { enabled: false });
  const result = await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.status, 'skipped');
  assert.equal(Object.keys(state.taskRuns).length, 0);
  await fixture.cleanup();
});

test('adapter error records failure state without clearing outbox', async () => {
  const fixture = await createFixture([]);
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('new-1', '柔造码')];
  await fixture.engine.runOnce('task-1');
  fixture.adapter.error = new Error('adapter unavailable');

  const result = await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.status, 'error');
  assert.equal(state.taskRuns['task-1']?.lastError, 'adapter unavailable');
  assert.equal(state.taskRuns['task-1']?.consecutiveFailures, 1);
  assert.equal(state.taskRuns['task-1']?.outbox.length, 1);
  assert.equal(state.taskRuns['task-1']?.runHistory?.at(-1)?.status, 'error');
  assert.equal(state.taskRuns['task-1']?.runHistory?.at(-1)?.error, 'adapter unavailable');
  await fixture.cleanup();
});

test('run history keeps recent run summaries', async () => {
  const fixture = await createFixture([event('old-1', '旧柔造码')]);
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('old-1', '旧柔造码'), event('new-1', '新的柔造码 RZF123')];
  await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();
  const history = state.taskRuns['task-1']?.runHistory ?? [];

  assert.equal(history.length, 2);
  assert.equal(history[0]?.status, 'ok');
  assert.equal(history[0]?.baselineAdded, 1);
  assert.equal(history[1]?.queued, 1);
  assert.equal(history[1]?.startedAt, '2026-08-21T00:00:00.000Z');
  assert.equal(history[1]?.finishedAt, '2026-08-21T00:00:00.000Z');
  await fixture.cleanup();
});

test('state retention bounds feed seen ids and notification keys', async () => {
  const fixture = await createFixture([]);
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = Array.from({ length: 5005 }, (_, index) => event(`new-${index}`, '普通更新'));

  await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();
  const runState = state.taskRuns['task-1'];

  assert.equal(runState?.seenEventIds.length, 5000);
  assert.equal(runState?.monitorRuns?.default?.seenEventIds.length, 5000);
  assert.equal(runState?.seenEventIds[0], 'new-5');
  assert.equal(runState?.notifiedEventKeys.length, 0);
  await fixture.cleanup();
});

test('state retention prunes terminal outbox items without dropping active pending items', async () => {
  const fixture = await createFixture([]);
  const now = new Date('2026-08-21T00:00:00.000Z').toISOString();
  await fixture.stateStore.save({
    taskRuns: {
      'task-1': {
        taskId: 'task-1',
        baselineEstablished: true,
        seenEventIds: [],
        notifiedEventKeys: Array.from({ length: 5005 }, (_, index) => `task-1:old-${index}`),
        monitorRuns: {
          default: {
            monitorId: 'default',
            baselineEstablished: true,
            seenEventIds: [],
            mode: 'feed',
          },
        },
        outbox: [
          ...Array.from({ length: 205 }, (_, index) => retainedOutboxItem(`rejected-${index}`, 'review_rejected', now)),
          ...Array.from({ length: 205 }, (_, index) => retainedOutboxItem(`failed-${index}`, 'failed', now, 1)),
          retainedOutboxItem('pending-keep', 'pending', now, 0, true),
          retainedOutboxItem('review-pending-keep', 'review_pending', now),
          retainedOutboxItem('review-failed-keep', 'review_failed', now),
        ],
        notificationHistory: Array.from({ length: 205 }, (_, index) => ({
          itemId: `sent-${index}`,
          sentAt: now,
          title: `sent ${index}`,
        })),
        failedNotificationHistory: Array.from({ length: 205 }, (_, index) => ({
          itemId: `failed-history-${index}`,
          failedAt: now,
          status: 'failed',
          title: `failed ${index}`,
        })),
        consecutiveFailures: 0,
      },
    },
  });

  await fixture.engine.flushOutbox('task-1');
  const state = await fixture.stateStore.load();
  const runState = state.taskRuns['task-1'];
  const outbox = runState?.outbox ?? [];

  assert.equal(runState?.notifiedEventKeys.length, 5000);
  assert.equal(runState?.notifiedEventKeys[0], 'task-1:old-5');
  assert.equal(runState?.notificationHistory?.length, 200);
  assert.equal(runState?.failedNotificationHistory?.length, 200);
  assert.equal(outbox.filter((item) => item.status === 'review_rejected').length, 200);
  assert.equal(outbox.filter((item) => item.status === 'failed').length, 200);
  assert.ok(outbox.some((item) => item.eventId === 'pending-keep'));
  assert.ok(outbox.some((item) => item.eventId === 'review-pending-keep'));
  assert.ok(outbox.some((item) => item.eventId === 'review-failed-keep'));
  await fixture.cleanup();
});

test('failed notification keeps outbox and increments attempts', async () => {
  const fixture = await createFixture([]);
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('new-1', '柔造码')];
  await fixture.engine.runOnce('task-1');
  fixture.notification.error = new Error('weixin unavailable');

  const result = await fixture.engine.flushOutbox('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.deliveryFailures, 1);
  assert.equal(state.taskRuns['task-1']?.outbox.length, 1);
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.status, 'failed');
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.attempts, 1);
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.lastError, 'weixin unavailable');
  assert.equal(state.taskRuns['task-1']?.failedNotificationHistory?.[0]?.itemId, 'task-1:new-1');
  assert.equal(state.taskRuns['task-1']?.failedNotificationHistory?.[0]?.status, 'failed');
  assert.equal(state.taskRuns['task-1']?.failedNotificationHistory?.[0]?.error, 'weixin unavailable');
  assert.equal(state.taskRuns['task-1']?.failedNotificationHistory?.[0]?.attempts, 1);
  await fixture.cleanup();
});

test('failed notification waits for retry delay before sending again', async () => {
  let current = new Date('2026-08-21T00:00:00.000Z');
  const fixture = await createFixture([], {
    notification: { channel: 'fake', target: 'user', retryDelayMs: 60_000 },
  }, {
    autoFlushNotifications: true,
    now: () => current,
  });
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('new-1', '柔造码')];
  fixture.notification.error = new Error('weixin unavailable');
  await fixture.engine.runOnce('task-1');
  const failed = await fixture.engine.flushOutbox('task-1');
  assert.equal(failed.deliveryFailures, 1);

  fixture.notification.error = undefined;
  const tooEarly = await fixture.engine.flushOutbox('task-1');
  let state = await fixture.stateStore.load();
  assert.equal(tooEarly.delivered, 0);
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.attempts, 1);

  current = new Date('2026-08-21T00:01:01.000Z');
  const retried = await fixture.engine.flushOutbox('task-1');
  state = await fixture.stateStore.load();
  assert.equal(retried.delivered, 1);
  assert.equal(state.taskRuns['task-1']?.outbox.length, 0);
  await fixture.cleanup();
});

test('failed notification stops retrying after max attempts', async () => {
  const fixture = await createFixture([], {
    notification: { channel: 'fake', target: 'user', maxAttempts: 1 },
  });
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('new-1', '柔造码')];
  await fixture.engine.runOnce('task-1');
  fixture.notification.error = new Error('weixin unavailable');

  const failed = await fixture.engine.flushOutbox('task-1');
  assert.equal(failed.deliveryFailures, 1);

  fixture.notification.error = undefined;
  const stopped = await fixture.engine.flushOutbox('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(stopped.delivered, 0);
  assert.equal(state.taskRuns['task-1']?.outbox.length, 1);
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.status, 'failed');
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.attempts, 1);
  await fixture.cleanup();
});

test('successful notification removes delivered outbox items', async () => {
  const fixture = await createFixture([]);
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('new-1', '柔造码')];
  await fixture.engine.runOnce('task-1');

  const result = await fixture.engine.flushOutbox('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.delivered, 1);
  assert.equal(fixture.notification.sent.length, 1);
  assert.equal(state.taskRuns['task-1']?.outbox.length, 0);
  assert.equal(state.taskRuns['task-1']?.notificationHistory?.[0]?.title, 'title new-1');
  assert.equal(state.taskRuns['task-1']?.notificationHistory?.[0]?.source, 'fake');
  await fixture.cleanup();
});

test('limited notification flush sends only the first due item', async () => {
  const fixture = await createFixture([]);
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('new-1', '柔造码'), event('new-2', '柔造码')];
  await fixture.engine.runOnce('task-1');

  const result = await fixture.engine.flushOutbox('task-1', { limit: 1 });
  const state = await fixture.stateStore.load();

  assert.equal(result.delivered, 1);
  assert.equal(fixture.notification.sent.length, 1);
  assert.equal(fixture.notification.sent[0]?.eventId, 'new-1');
  assert.equal(state.taskRuns['task-1']?.outbox.length, 1);
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.eventId, 'new-2');
  await fixture.cleanup();
});

test('partial notification item failure keeps only failed items for retry', async () => {
  const fixture = await createFixture([]);
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('new-1', '柔造码'), event('new-2', '柔造码')];
  await fixture.engine.runOnce('task-1');
  fixture.notification.failEventId = 'new-2';

  const result = await fixture.engine.flushOutbox('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.delivered, 1);
  assert.equal(result.deliveryFailures, 1);
  assert.deepEqual(fixture.notification.sent.map((item) => item.eventId), ['new-1']);
  assert.equal(state.taskRuns['task-1']?.outbox.length, 1);
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.eventId, 'new-2');
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.attempts, 1);
  assert.equal(state.taskRuns['task-1']?.notificationHistory?.[0]?.itemId, 'task-1:new-1');
  assert.equal(state.taskRuns['task-1']?.failedNotificationHistory?.[0]?.itemId, 'task-1:new-2');
  assert.equal(state.taskRuns['task-1']?.failedNotificationHistory?.[0]?.error, 'weixin item unavailable');
  await fixture.cleanup();
});

test('quiet hours delay notification without clearing outbox', async () => {
  const fixture = await createFixture([], {
    notification: {
      channel: 'weixin',
      target: 'me',
      quietHours: { enabled: true, start: '22:00', end: '08:00' },
    },
  }, {
    now: () => new Date('2026-08-21T23:30:00.000Z'),
  });
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('new-1', '柔造码')];
  await fixture.engine.runOnce('task-1');

  const result = await fixture.engine.flushOutbox('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.delivered, 0);
  assert.equal(fixture.notification.sent.length, 0);
  assert.equal(state.taskRuns['task-1']?.outbox.length, 1);
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.status, 'pending');
  await fixture.cleanup();
});

test('per-task hourly notification limit keeps extra outbox pending', async () => {
  const fixture = await createFixture([], {
    notification: {
      channel: 'weixin',
      target: 'me',
      rateLimit: { maxPerHour: 1 },
    },
  }, {
    now: () => new Date('2026-08-21T09:00:00.000Z'),
  });
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('new-1', '柔造码'), event('new-2', '柔造码')];
  await fixture.engine.runOnce('task-1');

  const result = await fixture.engine.flushOutbox('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.delivered, 1);
  assert.equal(fixture.notification.sent.length, 1);
  assert.equal(state.taskRuns['task-1']?.notificationHistory?.length, 1);
  assert.equal(state.taskRuns['task-1']?.outbox.length, 1);
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.eventId, 'new-2');
  await fixture.cleanup();
});

test('auto flush sends newly queued WeChat items after a run', async () => {
  const fixture = await createFixture([event('old-1', '旧柔造码')], {
    notification: { channel: 'weixin', target: 'me' },
  }, { autoFlushNotifications: true });
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('old-1', '旧柔造码'), event('new-1', '新的柔造码 RZF123')];

  const result = await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.queued, 1);
  assert.equal(result.delivered, 1);
  assert.equal(fixture.notification.sent.length, 1);
  assert.equal(state.taskRuns['task-1']?.outbox.length, 0);
  assert.equal(state.taskRuns['task-1']?.runHistory?.at(-1)?.delivered, 1);
  await fixture.cleanup();
});

test('auto flush sends due pending items together with current run items', async () => {
  const fixture = await createFixture([], {
    notification: { channel: 'weixin', target: 'me' },
  }, { autoFlushNotifications: true });
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('new-1', '柔造码')];
  fixture.notification.error = new Error('weixin unavailable');
  await fixture.engine.runOnce('task-1');
  fixture.notification.error = undefined;
  fixture.adapter.events = [event('new-1', '柔造码'), event('new-2', '柔造码')];

  const result = await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.queued, 1);
  assert.equal(result.delivered, 2);
  assert.equal(fixture.notification.sent.length, 2);
  assert.deepEqual(fixture.notification.sent.map((item) => item.eventId), ['new-1', 'new-2']);
  assert.equal(state.taskRuns['task-1']?.outbox.length, 0);
  await fixture.cleanup();
});

test('auto flush retries due pending items when a run queues nothing', async () => {
  const fixture = await createFixture([], {
    notification: { channel: 'weixin', target: 'me' },
  }, { autoFlushNotifications: true });
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('old-pending', '柔造码')];
  fixture.notification.error = new Error('weixin unavailable');
  await fixture.engine.runOnce('task-1');
  fixture.notification.error = undefined;

  const result = await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.queued, 0);
  assert.equal(result.delivered, 1);
  assert.equal(fixture.notification.sent.length, 1);
  assert.equal(fixture.notification.sent[0]?.eventId, 'old-pending');
  assert.equal(state.taskRuns['task-1']?.outbox.length, 0);
  await fixture.cleanup();
});

test('AI review enabled queues matched items for review instead of immediate delivery', async () => {
  const fixture = await createFixture([event('old-1', '旧柔造码')], {
    ai: {
      strategy: 'rules_only',
      review: { enabled: true, instructions: '只通知真正相关的内容' },
    },
    notification: { channel: 'weixin', target: 'me' },
  }, { autoFlushNotifications: true });
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('old-1', '旧柔造码'), event('new-1', '新的柔造码 RZF123')];

  const result = await fixture.engine.runOnce('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(result.queued, 1);
  assert.equal(result.delivered, 0);
  assert.equal(fixture.notification.sent.length, 0);
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.status, 'review_pending');
  await fixture.cleanup();
});

test('AI review batches items across tasks and sends only approved WeChat items', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'watchtower-review-batch-'));
  const taskStore = new JsonFileStore<TaskFile>(join(directory, 'tasks.json'), { tasks: [] });
  const stateStore = new JsonFileStore(join(directory, 'state.json'), EMPTY_MONITOR_STATE);
  const notification = new FakeNotificationPort();
  const reviewer = new FakeAiReviewer((item) => ({
    itemId: item.item.id,
    approved: item.item.eventId !== 'task-b-reject',
    reason: item.item.eventId.includes('reject') ? '不够相关' : '符合要求',
  }));
  const tasks = [
    reviewTask('task-a', 'feed-a'),
    reviewTask('task-b', 'feed-b'),
    reviewTask('task-c', 'feed-c'),
  ];
  const adapters = {
    'source-a': new FakeSourceAdapter([event('task-a-old', '旧柔造码')]),
    'source-b': new FakeSourceAdapter([event('task-b-old', '旧柔造码')]),
    'source-c': new FakeSourceAdapter([event('task-c-old', '旧柔造码')]),
  };
  const engine = new MonitorEngine({
    taskStore,
    stateStore,
    adapters,
    notificationPort: notification,
    aiReviewer: reviewer,
    autoFlushNotifications: true,
    now: () => new Date('2026-08-21T00:00:00.000Z'),
  });

  try {
    await taskStore.save({ tasks });
    for (const task of tasks) await engine.runOnce(task.id);
    adapters['source-a'].events = [event('task-a-old', '旧柔造码'), event('task-a-approve', '新的柔造码 A')];
    adapters['source-b'].events = [event('task-b-old', '旧柔造码'), event('task-b-reject', '新的柔造码 B')];
    adapters['source-c'].events = [event('task-c-old', '旧柔造码'), event('task-c-approve', '新的柔造码 C')];
    for (const task of tasks) await engine.runOnce(task.id);

    const review = await engine.reviewPendingOutbox();
    const state = await stateStore.load();

    assert.equal(reviewer.calls.length, 1);
    assert.equal(reviewer.calls[0]?.length, 3);
    assert.equal(review.reviewed, 3);
    assert.equal(review.approved, 2);
    assert.equal(review.rejected, 1);
    assert.equal(review.delivered, 2);
    assert.deepEqual(notification.sent.map((item) => item.eventId).sort(), ['task-a-approve', 'task-c-approve']);
    assert.equal(state.taskRuns['task-a']?.outbox.length, 0);
    assert.equal(state.taskRuns['task-a']?.reviewHistory?.[0]?.decision, 'approved');
    assert.equal(state.taskRuns['task-a']?.reviewHistory?.[0]?.title, 'title task-a-approve');
    assert.match(state.taskRuns['task-a']?.reviewHistory?.[0]?.promptVersion ?? '', /^sha256:[a-f0-9]{12}$/);
    assert.equal(state.taskRuns['task-b']?.outbox[0]?.status, 'review_rejected');
    assert.match(state.taskRuns['task-b']?.outbox[0]?.review?.promptVersion ?? '', /^sha256:[a-f0-9]{12}$/);
    assert.equal(state.taskRuns['task-b']?.reviewHistory?.[0]?.decision, 'rejected');
    assert.equal(state.taskRuns['task-b']?.reviewHistory?.[0]?.reason, '不够相关');
    assert.equal(state.taskRuns['task-c']?.outbox.length, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('AI review history is retained with a bounded recent window', async () => {
  const fixture = await createFixture([]);
  const now = new Date('2026-08-21T00:00:00.000Z').toISOString();
  await fixture.stateStore.save({
    taskRuns: {
      'task-1': {
        taskId: 'task-1',
        baselineEstablished: true,
        seenEventIds: [],
        notifiedEventKeys: [],
        monitorRuns: {
          default: {
            monitorId: 'default',
            baselineEstablished: true,
            seenEventIds: [],
            mode: 'feed',
          },
        },
        outbox: [],
        reviewHistory: Array.from({ length: 205 }, (_, index) => ({
          itemId: `item-${index}`,
          reviewedAt: now,
          status: 'review_rejected' as const,
          decision: 'rejected' as const,
          reason: `reason ${index}`,
          title: `title ${index}`,
        })),
        consecutiveFailures: 0,
      },
    },
  });

  await fixture.engine.flushOutbox('task-1');
  const state = await fixture.stateStore.load();

  assert.equal(state.taskRuns['task-1']?.reviewHistory?.length, 200);
  assert.equal(state.taskRuns['task-1']?.reviewHistory?.[0]?.itemId, 'item-5');
  await fixture.cleanup();
});

test('AI review respects per-task max items per run and leaves the rest pending', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'watchtower-review-limit-'));
  const taskStore = new JsonFileStore<TaskFile>(join(directory, 'tasks.json'), { tasks: [] });
  const stateStore = new JsonFileStore(join(directory, 'state.json'), EMPTY_MONITOR_STATE);
  const notification = new FakeNotificationPort();
  const reviewer = new FakeAiReviewer((item) => ({
    itemId: item.item.id,
    approved: true,
    reason: '符合要求',
  }));
  const tasks = [
    { ...reviewTask('task-a', 'feed-a'), ai: { strategy: 'rules_only' as const, review: { enabled: true, maxItemsPerRun: 1 } } },
    reviewTask('task-b', 'feed-b'),
  ];
  const adapters = {
    'source-a': new FakeSourceAdapter([event('task-a-old', '旧柔造码')]),
    'source-b': new FakeSourceAdapter([event('task-b-old', '旧柔造码')]),
  };
  const engine = new MonitorEngine({
    taskStore,
    stateStore,
    adapters,
    notificationPort: notification,
    aiReviewer: reviewer,
    autoFlushNotifications: false,
    now: () => new Date('2026-08-21T00:00:00.000Z'),
  });

  try {
    await taskStore.save({ tasks });
    for (const task of tasks) await engine.runOnce(task.id);
    adapters['source-a'].events = [
      event('task-a-old', '旧柔造码'),
      event('task-a-1', '新的柔造码 A1'),
      event('task-a-2', '新的柔造码 A2'),
      event('task-a-3', '新的柔造码 A3'),
    ];
    adapters['source-b'].events = [
      event('task-b-old', '旧柔造码'),
      event('task-b-1', '新的柔造码 B1'),
    ];
    for (const task of tasks) await engine.runOnce(task.id);

    const review = await engine.reviewPendingOutbox();
    const state = await stateStore.load();
    const taskAOutbox = state.taskRuns['task-a']?.outbox ?? [];
    const taskBOutbox = state.taskRuns['task-b']?.outbox ?? [];

    assert.equal(reviewer.calls.length, 1);
    assert.equal(reviewer.calls[0]?.length, 2);
    assert.equal(review.reviewed, 2);
    assert.equal(review.deferred, 2);
    assert.equal(taskAOutbox.filter((item) => item.status === 'pending').length, 1);
    assert.equal(taskAOutbox.filter((item) => item.status === 'review_pending').length, 2);
    assert.equal(taskBOutbox.filter((item) => item.status === 'pending').length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('AI review respects per-task daily item caps', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'watchtower-review-daily-limit-'));
  const taskStore = new JsonFileStore<TaskFile>(join(directory, 'tasks.json'), { tasks: [] });
  const stateStore = new JsonFileStore(join(directory, 'state.json'), EMPTY_MONITOR_STATE);
  const notification = new FakeNotificationPort();
  const reviewer = new FakeAiReviewer((item) => ({
    itemId: item.item.id,
    approved: true,
    reason: '符合要求',
  }));
  const task = {
    ...reviewTask('task-a', 'feed-a'),
    ai: { strategy: 'rules_only' as const, review: { enabled: true, maxItemsPerDay: 2 } },
  };
  const adapter = new FakeSourceAdapter([event('task-a-old', '旧柔造码')]);
  const engine = new MonitorEngine({
    taskStore,
    stateStore,
    adapters: { 'source-a': adapter },
    notificationPort: notification,
    aiReviewer: reviewer,
    autoFlushNotifications: false,
    now: () => new Date('2026-08-21T12:00:00.000Z'),
  });

  try {
    await taskStore.save({ tasks: [task] });
    await engine.runOnce(task.id);
    adapter.events = [
      event('task-a-old', '旧柔造码'),
      event('task-a-1', '新的柔造码 A1'),
      event('task-a-2', '新的柔造码 A2'),
      event('task-a-3', '新的柔造码 A3'),
    ];
    await engine.runOnce(task.id);

    const firstReview = await engine.reviewPendingOutbox();
    const secondReview = await engine.reviewPendingOutbox();
    const state = await stateStore.load();
    const taskOutbox = state.taskRuns[task.id]?.outbox ?? [];

    assert.equal(reviewer.calls.length, 1);
    assert.equal(reviewer.calls[0]?.length, 2);
    assert.equal(firstReview.reviewed, 2);
    assert.equal(firstReview.deferred, 1);
    assert.equal(secondReview.reviewed, 0);
    assert.equal(secondReview.deferred, 1);
    assert.deepEqual(state.taskRuns[task.id]?.reviewUsage, { date: '2026-08-21', reviewed: 2, month: '2026-08', reviewedThisMonth: 2 });
    assert.equal(taskOutbox.filter((item) => item.status === 'pending').length, 2);
    assert.equal(taskOutbox.filter((item) => item.status === 'review_pending').length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('AI review respects per-task monthly item caps', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'watchtower-review-monthly-limit-'));
  const taskStore = new JsonFileStore<TaskFile>(join(directory, 'tasks.json'), { tasks: [] });
  const stateStore = new JsonFileStore(join(directory, 'state.json'), EMPTY_MONITOR_STATE);
  const notification = new FakeNotificationPort();
  const reviewer = new FakeAiReviewer((item) => ({
    itemId: item.item.id,
    approved: true,
    reason: '符合要求',
  }));
  const task = {
    ...reviewTask('task-a', 'feed-a'),
    ai: { strategy: 'rules_only' as const, review: { enabled: true, maxItemsPerMonth: 2 } },
  };
  const adapter = new FakeSourceAdapter([event('task-a-old', '旧柔造码')]);
  const engine = new MonitorEngine({
    taskStore,
    stateStore,
    adapters: { 'source-a': adapter },
    notificationPort: notification,
    aiReviewer: reviewer,
    autoFlushNotifications: false,
    now: () => new Date('2026-08-21T12:00:00.000Z'),
  });

  try {
    await taskStore.save({ tasks: [task] });
    await engine.runOnce(task.id);
    adapter.events = [
      event('task-a-old', '旧柔造码'),
      event('task-a-1', '新的柔造码 A1'),
      event('task-a-2', '新的柔造码 A2'),
      event('task-a-3', '新的柔造码 A3'),
    ];
    await engine.runOnce(task.id);

    const firstReview = await engine.reviewPendingOutbox();
    const secondReview = await engine.reviewPendingOutbox();
    const state = await stateStore.load();
    const taskOutbox = state.taskRuns[task.id]?.outbox ?? [];

    assert.equal(reviewer.calls.length, 1);
    assert.equal(reviewer.calls[0]?.length, 2);
    assert.equal(firstReview.reviewed, 2);
    assert.equal(firstReview.deferred, 1);
    assert.equal(secondReview.reviewed, 0);
    assert.equal(secondReview.deferred, 1);
    assert.deepEqual(state.taskRuns[task.id]?.reviewUsage, { date: '2026-08-21', reviewed: 2, month: '2026-08', reviewedThisMonth: 2 });
    assert.equal(taskOutbox.filter((item) => item.status === 'pending').length, 2);
    assert.equal(taskOutbox.filter((item) => item.status === 'review_pending').length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('AI review without a reviewer holds items and does not spend notification calls', async () => {
  const fixture = await createFixture([], {
    ai: { strategy: 'rules_only', review: { enabled: true } },
    notification: { channel: 'weixin', target: 'me' },
  }, { autoFlushNotifications: true });
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('new-1', '新的柔造码')];
  await fixture.engine.runOnce('task-1');

  const review = await fixture.engine.reviewPendingOutbox();
  const state = await fixture.stateStore.load();

  assert.equal(review.reviewed, 1);
  assert.equal(review.failures, 1);
  assert.equal(fixture.notification.sent.length, 0);
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.status, 'review_failed');
  assert.equal(state.taskRuns['task-1']?.outbox[0]?.review?.reason, 'AI reviewer is not configured');
  await fixture.cleanup();
});

test('AI review send_by_rules auto flushes items released after reviewer failure', async () => {
  const fixture = await createFixture([], {
    ai: { strategy: 'rules_only', review: { enabled: true, onError: 'send_by_rules' } },
    notification: { channel: 'weixin', target: 'me' },
  }, { autoFlushNotifications: true });
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('new-1', '新的柔造码')];
  await fixture.engine.runOnce('task-1');

  const review = await fixture.engine.reviewPendingOutbox();
  const state = await fixture.stateStore.load();

  assert.equal(review.reviewed, 1);
  assert.equal(review.failures, 1);
  assert.equal(review.delivered, 1);
  assert.equal(fixture.notification.sent.length, 1);
  assert.equal(fixture.notification.sent[0]?.eventId, 'new-1');
  assert.equal(state.taskRuns['task-1']?.outbox.length, 0);
  await fixture.cleanup();
});

test('AI review send_by_rules auto flushes items released after reviewer throws', async () => {
  const fixture = await createFixture([], {
    ai: { strategy: 'rules_only', review: { enabled: true, onError: 'send_by_rules' } },
    notification: { channel: 'weixin', target: 'me' },
  }, {
    autoFlushNotifications: true,
    aiReviewer: new ThrowingAiReviewer(),
  });
  await fixture.engine.runOnce('task-1');
  fixture.adapter.events = [event('new-1', '新的柔造码')];
  await fixture.engine.runOnce('task-1');

  const review = await fixture.engine.reviewPendingOutbox();
  const state = await fixture.stateStore.load();

  assert.equal(review.reviewed, 1);
  assert.equal(review.failures, 1);
  assert.equal(review.delivered, 1);
  assert.equal(fixture.notification.sent.length, 1);
  assert.equal(state.taskRuns['task-1']?.outbox.length, 0);
  await fixture.cleanup();
});

class FakeSourceAdapter implements SourceAdapter {
  events: NormalizedEvent[];
  error?: Error;
  calls = 0;

  constructor(events: NormalizedEvent[]) {
    this.events = events;
  }

  async fetch(): Promise<NormalizedEvent[]> {
    this.calls += 1;
    if (this.error) throw this.error;
    return this.events;
  }
}

class TargetedSourceAdapter implements SourceAdapter {
  constructor(
    public eventsByTarget: Record<string, NormalizedEvent[] | Error>,
    private readonly calls: string[] = [],
  ) {}

  async fetch(task: MonitorTask): Promise<NormalizedEvent[]> {
    this.calls.push(task.source.target);
    const result = this.eventsByTarget[task.source.target] ?? [];
    if (result instanceof Error) throw result;
    return result;
  }
}

class FakeNotificationPort implements NotificationPort {
  sent: OutboxItem[] = [];
  error?: Error;
  failEventId?: string;

  async send(items: OutboxItem[]): Promise<void> {
    if (this.error) throw this.error;
    if (items.some((item) => item.eventId === this.failEventId)) throw new Error('weixin item unavailable');
    this.sent.push(...items);
  }
}

class FakeAiReviewer implements AiReviewer {
  readonly calls: AiReviewItem[][] = [];

  constructor(private readonly decide: (item: AiReviewItem) => { itemId: string; approved: boolean; reason: string }) {}

  async review(items: AiReviewItem[]) {
    this.calls.push(items);
    return items.map((item) => this.decide(item));
  }
}

class ThrowingAiReviewer implements AiReviewer {
  async review(): Promise<never> {
    throw new Error('reviewer unavailable');
  }
}

test('rate limited monitor cools down and is skipped until cooldown expires', async () => {
  let clock = new Date('2026-08-21T00:00:00.000Z');
  const fixture = await createFixture([], {}, { now: () => clock });
  fixture.adapter.error = new Error('RATE_LIMITED: 小红书疑似触发风控/限流');

  await fixture.engine.runOnce('task-1');
  const cooled = await fixture.stateStore.load();
  const blockedUntil = cooled.taskRuns['task-1']?.monitorRuns?.default?.blockedUntil;
  assert.ok(blockedUntil, '收到限流信号后应写入冷却截止时间');
  assert.equal(fixture.adapter.calls, 1);

  // 冷却期内：跳过该监控项，不再发请求
  clock = new Date('2026-08-21T00:05:00.000Z');
  fixture.adapter.error = undefined;
  fixture.adapter.events = [event('new-1', '新的柔造码')];
  await fixture.engine.runOnce('task-1');
  assert.equal(fixture.adapter.calls, 1, '冷却期内不应再次调用 adapter');
  const duringCooldown = await fixture.stateStore.load();
  assert.notEqual(
    duringCooldown.taskRuns['task-1']?.monitorRuns?.default?.baselineEstablished,
    true,
    '冷却中被跳过时不能拿空结果建立基线',
  );

  // 冷却结束后：恢复请求并建立基线
  clock = new Date(blockedUntil);
  await fixture.engine.runOnce('task-1');
  assert.equal(fixture.adapter.calls, 2, '冷却结束后应恢复请求');

  await fixture.cleanup();
});

test('repeated empty fetches enter cooldown only after the configured threshold', async () => {
  const fixture = await createFixture([]);

  await fixture.engine.runOnce('task-1');
  await fixture.engine.runOnce('task-1');
  const before = await fixture.stateStore.load();
  assert.equal(before.taskRuns['task-1']?.monitorRuns?.default?.blockedUntil, undefined);
  assert.equal(before.taskRuns['task-1']?.monitorRuns?.default?.emptyFetches, 2);

  await fixture.engine.runOnce('task-1');
  const after = await fixture.stateStore.load();
  assert.ok(after.taskRuns['task-1']?.monitorRuns?.default?.blockedUntil, '连续 3 次空结果应进入冷却');

  await fixture.cleanup();
});

async function createFixture(
  events: NormalizedEvent[],
  taskOverrides: Partial<MonitorTask> = {},
  engineOptions: { autoFlushNotifications?: boolean; now?: () => Date; aiReviewer?: AiReviewer } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'watchtower-core-'));
  const task: MonitorTask = {
    id: 'task-1',
    name: '柔造码监控',
    enabled: true,
    source: { type: 'fake', target: 'creator-a' },
    schedule: { intervalMs: 60_000 },
    filters: { keywords: ['柔造码'] },
    scan: { body: true, comments: true, images: false, ocr: false },
    ai: { strategy: 'rules_only' },
    notification: { channel: 'fake', target: 'user' },
    createdAt: '2026-08-21T00:00:00.000Z',
    updatedAt: '2026-08-21T00:00:00.000Z',
    ...taskOverrides,
  };
  const taskStore = new JsonFileStore<TaskFile>(join(directory, 'tasks.json'), { tasks: [task] });
  const stateStore = new JsonFileStore(join(directory, 'state.json'), EMPTY_MONITOR_STATE);
  const adapter = new FakeSourceAdapter(events);
  const notification = new FakeNotificationPort();
  const engine = new MonitorEngine({
    taskStore,
    stateStore,
    adapters: { fake: adapter },
    notificationPort: notification,
    autoFlushNotifications: engineOptions.autoFlushNotifications,
    aiReviewer: engineOptions.aiReviewer,
    now: engineOptions.now ?? (() => new Date('2026-08-21T00:00:00.000Z')),
  });

  await taskStore.save({ tasks: [task] });
  return {
    adapter,
    engine,
    notification,
    taskStore,
    stateStore,
    cleanup: () => rm(directory, { recursive: true, force: true }),
  };
}

function reviewTask(id: string, target: string): MonitorTask {
  return {
    id,
    name: id,
    enabled: true,
    source: { type: `source-${id.at(-1)}`, target },
    schedule: { intervalMs: 60_000 },
    filters: { keywords: ['柔造码'] },
    scan: { body: true, comments: true, images: false, ocr: false },
    ai: {
      strategy: 'rules_only',
      review: { enabled: true, instructions: '只通知有价值的内容' },
    },
    notification: { channel: 'weixin', target: 'me' },
    createdAt: '2026-08-21T00:00:00.000Z',
    updatedAt: '2026-08-21T00:00:00.000Z',
  };
}

function event(id: string, body: string): NormalizedEvent {
  return {
    eventId: id,
    source: 'fake',
    sourceItemId: id,
    title: `title ${id}`,
    body,
    capturedAt: '2026-08-21T00:00:00.000Z',
  };
}

function snapshotEvent(fingerprint: string, body: string): NormalizedEvent {
  return {
    eventId: `web:${fingerprint}`,
    source: 'web',
    sourceItemId: 'https://example.com/product',
    title: 'Product page',
    body,
    capturedAt: '2026-08-21T00:00:00.000Z',
    metadata: {
      contentHash: fingerprint,
    },
  };
}

function retainedOutboxItem(
  id: string,
  status: OutboxItem['status'],
  timestamp: string,
  attempts = 0,
  quiet = false,
): OutboxItem {
  return {
    id: `task-1:${id}`,
    taskId: 'task-1',
    eventId: id,
    event: event(id, '柔造码'),
    reason: 'test',
    status,
    attempts,
    createdAt: timestamp,
    updatedAt: timestamp,
    notification: {
      channel: 'fake',
      target: 'user',
      maxAttempts: 1,
      ...(quiet ? { quietHours: { enabled: true, start: '00:00', end: '23:59' } } : {}),
    },
  };
}
