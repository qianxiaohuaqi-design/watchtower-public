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
import { OpenClawWeixinNotificationPort, previewOutbox } from '@watchtower-mcp/notifications';
import { AgentReachXiaohongshuAdapter, OpenCliXiaohongshuSearchClient } from './index.js';
import { devXhsDataDir, devXhsTaskId } from './dev-xhs-config.js';

class NoopNotificationPort implements NotificationPort {
  async send(_items: OutboxItem[]): Promise<void> {}
}

const query = process.argv[2] ?? '柔造码';
const dataDir = devXhsDataDir();
const taskId = devXhsTaskId(query);
const intervalMs = parsePositiveInteger(process.env.WATCHTOWER_WATCH_INTERVAL_MS, 300_000);
const durationMs = parsePositiveInteger(process.env.WATCHTOWER_WATCH_DURATION_MS, 3_600_000);
const dryRun = process.env.WATCHTOWER_WEIXIN_DRY_RUN !== '0';
const startedAt = Date.now();
let rounds = 0;
let queuedTotal = 0;
let deliveredTotal = 0;
let deliveryFailureTotal = 0;

const taskStore = new JsonFileStore<TaskFile>(resolve(dataDir, 'tasks.json'), { tasks: [] });
const stateStore = new JsonFileStore(resolve(dataDir, 'state.json'), EMPTY_MONITOR_STATE);
const adapter = new AgentReachXiaohongshuAdapter(new OpenCliXiaohongshuSearchClient({ limit: 3 }));
const notificationPort = dryRun ? new NoopNotificationPort() : new OpenClawWeixinNotificationPort({
  openclawBin: process.env.OPENCLAW_BIN,
  accountId: process.env.WATCHTOWER_WEIXIN_ACCOUNT ?? process.env.ROUZAO_WEIXIN_ACCOUNT ?? '',
  target: process.env.WATCHTOWER_WEIXIN_TARGET ?? process.env.ROUZAO_WEIXIN_TARGET ?? '',
  dryRun: false,
  timeoutMs: parsePositiveInteger(process.env.WATCHTOWER_WEIXIN_TIMEOUT_MS, 120_000),
});
const engine = new MonitorEngine({
  taskStore,
  stateStore,
  adapters: { 'agent-reach:xiaohongshu': adapter },
  notificationPort,
});

await upsertXhsTask();

process.on('SIGINT', () => {
  printSummary('interrupted');
  process.exit(0);
});

while (Date.now() - startedAt <= durationMs) {
  await runRound();
  if (Date.now() - startedAt + intervalMs > durationMs) break;
  await sleep(intervalMs);
}

printSummary('completed');

async function runRound(): Promise<void> {
  rounds += 1;
  const result = await engine.runOnce(taskId);
  queuedTotal += result.queued;
  let flush = { delivered: 0, deliveryFailures: 0 };
  const state = await stateStore.load();
  const outbox = state.taskRuns[taskId]?.outbox ?? [];
  if (outbox.length > 0 && !dryRun) {
    flush = await engine.flushOutbox(taskId, { limit: 1 });
  }
  deliveredTotal += flush.delivered;
  deliveryFailureTotal += flush.deliveryFailures;
  const nextState = await stateStore.load();
  const nextOutbox = nextState.taskRuns[taskId]?.outbox ?? [];
  console.log(JSON.stringify({
    round: rounds,
    dryRun,
    result,
    flush,
    outboxCount: nextOutbox.length,
    preview: dryRun ? previewOutbox(nextOutbox.slice(0, 1)) : [],
  }, null, 2));
}

async function upsertXhsTask(): Promise<void> {
  const now = new Date().toISOString();
  const taskFile = await taskStore.load();
  const nextTask: MonitorTask = {
    id: taskId,
    name: `OpenCLI 小红书搜索 watch：${query}`,
    enabled: true,
    source: { type: 'agent-reach:xiaohongshu', target: query },
    schedule: { intervalMs },
    filters: { keywords: [] },
    scan: { body: true, comments: false, images: false, ocr: false },
    ai: { strategy: 'rules_only' },
    notification: { channel: dryRun ? 'dry-run' : 'openclaw-weixin' },
    createdAt: now,
    updatedAt: now,
  };
  const existingIndex = taskFile.tasks.findIndex((item) => item.id === taskId);
  if (existingIndex === -1) taskFile.tasks.push(nextTask);
  else taskFile.tasks[existingIndex] = { ...nextTask, createdAt: taskFile.tasks[existingIndex]?.createdAt ?? now };
  await taskStore.save(taskFile);
}

function printSummary(status: string): void {
  console.log(JSON.stringify({
    status,
    query,
    dataDir,
    rounds,
    queuedTotal,
    deliveredTotal,
    deliveryFailureTotal,
    elapsedMs: Date.now() - startedAt,
  }, null, 2));
}

function parsePositiveInteger(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error('watch numeric env vars must be positive integers');
  return parsed;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}
