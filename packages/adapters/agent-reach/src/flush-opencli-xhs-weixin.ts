import { resolve } from 'node:path';
import {
  EMPTY_MONITOR_STATE,
  JsonFileStore,
  MonitorEngine,
  type MonitorState,
  type TaskFile,
} from '@watchtower-mcp/core';
import { OpenClawWeixinNotificationPort, previewOutbox } from '@watchtower-mcp/notifications';
import { devXhsDataDir, devXhsTaskId } from './dev-xhs-config.js';

const args = process.argv.slice(2);
const query = args.find((arg) => !arg.startsWith('--')) ?? '柔造码';
const sendAll = args.includes('--all');
const dataDir = devXhsDataDir();
const taskId = devXhsTaskId(query);
const dryRun = process.env.WATCHTOWER_WEIXIN_DRY_RUN !== '0';
const accountId = process.env.WATCHTOWER_WEIXIN_ACCOUNT ?? process.env.ROUZAO_WEIXIN_ACCOUNT ?? '';
const target = process.env.WATCHTOWER_WEIXIN_TARGET ?? process.env.ROUZAO_WEIXIN_TARGET ?? '';
const timeoutMs = parseOptionalPositiveInteger(process.env.WATCHTOWER_WEIXIN_TIMEOUT_MS);

const taskStore = new JsonFileStore<TaskFile>(resolve(dataDir, 'tasks.json'), { tasks: [] });
const stateStore = new JsonFileStore<MonitorState>(resolve(dataDir, 'state.json'), EMPTY_MONITOR_STATE);
const state = await stateStore.load();
const dueItems = (state.taskRuns[taskId]?.outbox ?? []).filter((item) => item.status === 'pending' || item.status === 'failed');

if (dueItems.length === 0) {
  console.log(JSON.stringify({
    dataDir,
    taskId,
    sent: false,
    reason: 'outbox_empty',
  }, null, 2));
  process.exit(0);
}

if (dryRun) {
  console.log(JSON.stringify({
    dataDir,
    taskId,
    sent: false,
    blocked: true,
    reason: 'dry_run_enabled',
    nextStep: 'Run dev:xhs:notify-test first, then set WATCHTOWER_WEIXIN_DRY_RUN=0 for a real send.',
    pendingCount: dueItems.length,
    preview: previewOutbox(dueItems.slice(0, sendAll ? dueItems.length : 1)),
  }, null, 2));
  process.exit(0);
}

if (!sendAll && dueItems.length > 1) {
  console.log(JSON.stringify({
    dataDir,
    taskId,
    sent: false,
    blocked: true,
    reason: 'multiple_due_items',
    pendingCount: dueItems.length,
    nextStep: 'Re-run with --all only after reviewing the outbox, or clear/send items one by one.',
    preview: previewOutbox(dueItems.slice(0, 3)),
  }, null, 2));
  process.exit(1);
}

const port = new OpenClawWeixinNotificationPort({
  openclawBin: process.env.OPENCLAW_BIN,
  accountId,
  target,
  dryRun: false,
  timeoutMs,
});

const engine = new MonitorEngine({
  taskStore,
  stateStore,
  adapters: {},
  notificationPort: port,
});

const result = await engine.flushOutbox(taskId, sendAll ? {} : { limit: 1 });
const nextState = await stateStore.load();
const remainingOutbox = nextState.taskRuns[taskId]?.outbox ?? [];

console.log(JSON.stringify({
  dataDir,
  taskId,
  sent: result.delivered > 0,
  result,
  remainingOutboxCount: remainingOutbox.length,
  remainingPreview: previewOutbox(remainingOutbox.slice(0, 3)),
}, null, 2));

function parseOptionalPositiveInteger(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error('WATCHTOWER_WEIXIN_TIMEOUT_MS must be a positive integer');
  return parsed;
}
