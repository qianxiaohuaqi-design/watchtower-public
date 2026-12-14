import { resolve } from 'node:path';
import {
  EMPTY_MONITOR_STATE,
  JsonFileStore,
  type MonitorState,
} from '@watchtower-mcp/core';
import { previewOutbox } from '@watchtower-mcp/notifications';
import { devXhsDataDir, devXhsTaskId } from './dev-xhs-config.js';

const query = process.argv[2] ?? '柔造码';
const dataDir = devXhsDataDir();
const taskId = devXhsTaskId(query);
const stateStore = new JsonFileStore<MonitorState>(resolve(dataDir, 'state.json'), EMPTY_MONITOR_STATE);
const state = await stateStore.load();
const runState = state.taskRuns[taskId];
const outbox = runState?.outbox ?? [];

console.log(JSON.stringify({
  dataDir,
  taskId,
  baselineEstablished: runState?.baselineEstablished ?? false,
  seenCount: runState?.seenEventIds.length ?? 0,
  outboxCount: outbox.length,
  previews: previewOutbox(outbox),
}, null, 2));
