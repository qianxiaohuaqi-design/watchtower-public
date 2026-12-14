import { resolve } from 'node:path';
import {
  EMPTY_MONITOR_STATE,
  JsonFileStore,
  MonitorEngine,
  type MonitorTask,
  type NotificationPort,
  type OutboxItem,
  type SourceAdapter,
  type TaskFile,
} from '@watchtower-mcp/core';
import { stableHash } from './shared.js';

class NoopNotificationPort implements NotificationPort {
  async send(_items: OutboxItem[]): Promise<void> {}
}

export interface DevTaskOptions {
  dataDir: string;
  sourceType: string;
  target: string;
  name: string;
  adapter: SourceAdapter;
  intervalMs?: number;
  keywords?: string[];
  scan?: MonitorTask['scan'];
}

export async function runDevTask(options: DevTaskOptions): Promise<void> {
  const taskId = devTaskId(options.sourceType, options.target);
  const now = new Date().toISOString();
  const taskStore = new JsonFileStore<TaskFile>(resolve(options.dataDir, 'tasks.json'), { tasks: [] });
  const stateStore = new JsonFileStore(resolve(options.dataDir, 'state.json'), EMPTY_MONITOR_STATE);
  const taskFile = await taskStore.load();
  const task = upsertTask(taskFile, {
    id: taskId,
    name: options.name,
    enabled: true,
    source: { type: options.sourceType, target: options.target },
    schedule: { intervalMs: options.intervalMs ?? 300_000 },
    filters: { keywords: options.keywords ?? [] },
    scan: options.scan ?? { body: true, comments: false, images: false, ocr: false },
    ai: { strategy: 'rules_only' },
    notification: { channel: 'noop' },
    createdAt: now,
    updatedAt: now,
  });
  await taskStore.save(taskFile);

  const engine = new MonitorEngine({
    taskStore,
    stateStore,
    adapters: { [options.sourceType]: options.adapter },
    notificationPort: new NoopNotificationPort(),
  });
  const result = await engine.runOnce(task.id);
  const state = await stateStore.load();
  const runState = state.taskRuns[task.id];

  console.log(JSON.stringify({
    dataDir: options.dataDir,
    taskId: task.id,
    sourceType: options.sourceType,
    target: options.target,
    result,
    baselineEstablished: runState?.baselineEstablished ?? false,
    seenCount: runState?.seenEventIds.length ?? 0,
    outboxCount: runState?.outbox.length ?? 0,
    latestOutboxEventIds: runState?.outbox.slice(-5).map((item) => item.eventId) ?? [],
  }, null, 2));
}

export function devTaskId(sourceType: string, target: string): string {
  return `${sourceType}:${stableHash(target)}`;
}

function upsertTask(taskFile: TaskFile, nextTask: MonitorTask): MonitorTask {
  const existingIndex = taskFile.tasks.findIndex((item) => item.id === nextTask.id);
  if (existingIndex === -1) {
    taskFile.tasks.push(nextTask);
    return nextTask;
  }
  const existing = taskFile.tasks[existingIndex];
  const merged = {
    ...nextTask,
    createdAt: existing?.createdAt ?? nextTask.createdAt,
  };
  taskFile.tasks[existingIndex] = merged;
  return merged;
}
