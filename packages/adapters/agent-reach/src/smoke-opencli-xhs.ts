import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EMPTY_MONITOR_STATE,
  JsonFileStore,
  MonitorEngine,
  type NotificationPort,
  type OutboxItem,
  type TaskFile,
} from '@watchtower-mcp/core';
import { AgentReachXiaohongshuAdapter, OpenCliXiaohongshuSearchClient } from './index.js';

class NoopNotificationPort implements NotificationPort {
  async send(_items: OutboxItem[]): Promise<void> {}
}

const query = process.argv[2] ?? '柔造码';
const taskFile: TaskFile = {
  tasks: [{
    id: 'xhs-smoke',
    name: `OpenCLI 小红书搜索 smoke: ${query}`,
    enabled: true,
    source: { type: 'agent-reach:xiaohongshu', target: query },
    schedule: { intervalMs: 60_000 },
    filters: { keywords: [query] },
    scan: { body: true, comments: false, images: false, ocr: false },
    ai: { strategy: 'rules_only' },
    notification: { channel: 'noop' },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }],
};

const directory = await mkdtemp(join(tmpdir(), 'watchtower-opencli-xhs-'));
try {
  const taskStore = new JsonFileStore<TaskFile>(join(directory, 'tasks.json'), taskFile);
  const stateStore = new JsonFileStore(join(directory, 'state.json'), EMPTY_MONITOR_STATE);
  await taskStore.save(taskFile);

  const adapter = new AgentReachXiaohongshuAdapter(new OpenCliXiaohongshuSearchClient({ limit: 3 }));
  const engine = new MonitorEngine({
    taskStore,
    stateStore,
    adapters: { 'agent-reach:xiaohongshu': adapter },
    notificationPort: new NoopNotificationPort(),
  });
  const result = await engine.runOnce('xhs-smoke');
  const state = await stateStore.load();
  const seen = state.taskRuns['xhs-smoke']?.seenEventIds ?? [];

  console.log(JSON.stringify({
    result,
    seenCount: seen.length,
    firstSeenEventId: seen[0] ?? null,
    tempStateDir: directory,
  }, null, 2));
} finally {
  await rm(directory, { recursive: true, force: true });
}
