import { resolve } from 'node:path';
import {
  EMPTY_MONITOR_STATE,
  JsonFileStore,
  type MonitorState,
} from '@watchtower-mcp/core';
import { OpenClawWeixinNotificationPort, previewOutbox } from '@watchtower-mcp/notifications';
import { devXhsDataDir, devXhsTaskId } from './dev-xhs-config.js';

const query = process.argv[2] ?? '柔造码';
const dataDir = devXhsDataDir();
const taskId = devXhsTaskId(query);
const dryRun = process.env.WATCHTOWER_WEIXIN_DRY_RUN !== '0';
const accountId = process.env.WATCHTOWER_WEIXIN_ACCOUNT ?? process.env.ROUZAO_WEIXIN_ACCOUNT ?? (dryRun ? 'dry-run-account' : '');
const target = process.env.WATCHTOWER_WEIXIN_TARGET ?? process.env.ROUZAO_WEIXIN_TARGET ?? (dryRun ? 'dry-run@im.wechat' : '');

const stateStore = new JsonFileStore<MonitorState>(resolve(dataDir, 'state.json'), EMPTY_MONITOR_STATE);
const state = await stateStore.load();
const outbox = state.taskRuns[taskId]?.outbox ?? [];
const item = outbox.find((candidate) => candidate.status === 'pending' || candidate.status === 'failed');

if (!item) {
  console.log(JSON.stringify({
    dataDir,
    taskId,
    dryRun,
    sent: false,
    reason: 'outbox_empty',
  }, null, 2));
  process.exit(0);
}

const port = new OpenClawWeixinNotificationPort({
  openclawBin: process.env.OPENCLAW_BIN,
  accountId,
  target,
  dryRun,
});

await port.send([item]);

console.log(JSON.stringify({
  dataDir,
  taskId,
  dryRun,
  sent: !dryRun,
  outboxMutated: false,
  preview: previewOutbox([item])[0],
  dryRunCommands: port.dryRunSends.map((send) => ({
    file: send.file,
    args: send.args.map((arg) => arg === send.text ? '[NOTIFICATION_TEXT]' : arg),
    text: send.text,
  })),
}, null, 2));
