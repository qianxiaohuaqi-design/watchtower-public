import { resolve } from 'node:path';
import {
  EMPTY_MONITOR_STATE,
  JsonFileStore,
  MonitorEngine,
  type MonitorTask,
  type NotificationPort,
  type OutboxItem,
  type TaskFile,
} from '@watchtower-mcp/core';
import { AgentReachXiaohongshuAdapter, OpenCliXiaohongshuSearchClient } from './index.js';
import { devXhsDataDir, devXhsTaskId } from './dev-xhs-config.js';

class NoopNotificationPort implements NotificationPort {
  async send(_items: OutboxItem[]): Promise<void> {}
}

const query = process.argv[2] ?? '柔造码';
const dataDir = devXhsDataDir();
const taskId = devXhsTaskId(query);
const now = new Date().toISOString();

const taskStore = new JsonFileStore<TaskFile>(resolve(dataDir, 'tasks.json'), { tasks: [] });
const stateStore = new JsonFileStore(resolve(dataDir, 'state.json'), EMPTY_MONITOR_STATE);

const taskFile = await taskStore.load();
const task = upsertTask(taskFile, {
  id: taskId,
  name: `OpenCLI 小红书搜索：${query}`,
  enabled: true,
  source: { type: 'agent-reach:xiaohongshu', target: query },
  schedule: { intervalMs: 60_000 },
  filters: { keywords: [] },
  scan: { body: true, comments: false, images: false, ocr: false },
  ai: { strategy: 'rules_only' },
  notification: { channel: 'noop' },
  createdAt: now,
  updatedAt: now,
});
await taskStore.save(taskFile);

const adapter = new AgentReachXiaohongshuAdapter(new OpenCliXiaohongshuSearchClient({ limit: 3 }));
const engine = new MonitorEngine({
  taskStore,
  stateStore,
  adapters: { 'agent-reach:xiaohongshu': adapter },
  notificationPort: new NoopNotificationPort(),
});
const result = await engine.runOnce(task.id);
const state = await stateStore.load();
const runState = state.taskRuns[task.id];

console.log(JSON.stringify({
  dataDir,
  taskId: task.id,
  result,
  baselineEstablished: runState?.baselineEstablished ?? false,
  seenCount: runState?.seenEventIds.length ?? 0,
  outboxCount: runState?.outbox.length ?? 0,
  latestOutboxEventIds: runState?.outbox.slice(-5).map((item) => item.eventId) ?? [],
}, null, 2));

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
