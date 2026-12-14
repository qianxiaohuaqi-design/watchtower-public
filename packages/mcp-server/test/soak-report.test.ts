import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MonitorState, TaskFile } from '@watchtower-mcp/core';
import { analyzeSoakRun } from '../src/soak-report.js';

test('soak report summarizes a healthy noop run', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'watchtower-soak-report-'));
  try {
    await writeSoakFiles(directory, { notificationChannel: 'noop', status: 'ok' });

    const report = await analyzeSoakRun(directory);

    assert.equal(report.ok, true);
    assert.equal(report.taskCount, 1);
    assert.equal(report.nonNoopTaskCount, 0);
    assert.equal(report.runCount, 1);
    assert.equal(report.errorRunCount, 0);
    assert.equal(report.seenEventCount, 1);
    assert.deepEqual(report.failures, []);
    assert.equal(report.tasks[0]?.baselineEstablished, true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('soak report flags errors, non-noop notifications, and duplicate outbox ids', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'watchtower-soak-report-'));
  try {
    await writeSoakFiles(directory, { notificationChannel: 'weixin', status: 'error', duplicateOutbox: true });

    const report = await analyzeSoakRun(directory);

    assert.equal(report.ok, false);
    assert.equal(report.nonNoopTaskCount, 1);
    assert.equal(report.errorRunCount, 1);
    assert.equal(report.duplicateOutboxIdCount, 1);
    assert.equal(report.failures.some((failure) => failure.includes('not using noop')), true);
    assert.equal(report.failures.some((failure) => failure.includes('error run')), true);
    assert.equal(report.failures.some((failure) => failure.includes('duplicate outbox')), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

async function writeSoakFiles(
  directory: string,
  options: { notificationChannel: string; status: 'ok' | 'error'; duplicateOutbox?: boolean },
): Promise<void> {
  const tasks: TaskFile = {
    tasks: [{
      id: 'soak-test',
      name: 'Soak Test',
      enabled: true,
      profile: 'test',
      source: { type: 'agent-reach:rss', target: 'https://hnrss.org/frontpage' },
      schedule: { intervalMs: 60_000 },
      filters: { keywords: [] },
      scan: { body: true, comments: false, images: false, ocr: false },
      ai: { strategy: 'rules_only' },
      notification: { channel: options.notificationChannel },
      createdAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:00.000Z',
    }],
  };
  const outbox = options.duplicateOutbox
    ? [outboxItem('same-id'), outboxItem('same-id')]
    : [];
  const state: MonitorState = {
    taskRuns: {
      'soak-test': {
        taskId: 'soak-test',
        baselineEstablished: true,
        seenEventIds: ['rss:item-1'],
        notifiedEventKeys: [],
        outbox,
        runHistory: [{
          taskId: 'soak-test',
          status: options.status,
          fetched: options.status === 'ok' ? 1 : 0,
          baselineAdded: options.status === 'ok' ? 1 : 0,
          queued: 0,
          delivered: 0,
          deliveryFailures: 0,
          error: options.status === 'error' ? 'network timeout' : undefined,
          startedAt: '2026-09-01T00:00:00.000Z',
          finishedAt: '2026-09-01T00:00:01.000Z',
        }],
        lastRunAt: '2026-09-01T00:00:01.000Z',
        lastError: options.status === 'error' ? 'network timeout' : undefined,
        consecutiveFailures: options.status === 'error' ? 1 : 0,
      },
    },
  };
  await writeFile(join(directory, 'tasks.json'), `${JSON.stringify(tasks, null, 2)}\n`, 'utf8');
  await writeFile(join(directory, 'state.json'), `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

function outboxItem(id: string): MonitorState['taskRuns'][string]['outbox'][number] {
  return {
    id,
    taskId: 'soak-test',
    eventId: id,
    event: {
      eventId: id,
      source: 'rss',
      sourceItemId: id,
      title: 'Item',
      capturedAt: '2026-09-01T00:00:00.000Z',
    },
    reason: 'new_item',
    status: 'pending',
    attempts: 0,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
  };
}
