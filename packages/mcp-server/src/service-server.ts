#!/usr/bin/env node
import { WatchtowerController } from './controller.js';
import { createWatchtowerHttpServer } from './http-server.js';
import { OpenClawAiReviewer } from './openclaw-ai-reviewer.js';
import { AsyncOperationQueue } from './operation-queue.js';
import { resolveDefaultDataDir } from './paths.js';
import { createMultiChannelNotificationSetup, createServiceNotificationSetup } from './service-notifications.js';
import { assertSafeWebExposure } from './startup-safety.js';
import { WatchtowerWorker, type WorkerLog } from './worker.js';

const port = Number(process.env.WATCHTOWER_WEB_PORT ?? '8788');
const host = process.env.WATCHTOWER_WEB_HOST ?? '127.0.0.1';
const pollMs = Number(process.env.WATCHTOWER_WORKER_POLL_MS ?? '30000');
const aiReviewIntervalMs = parseOptionalPositiveInteger(process.env.WATCHTOWER_AI_REVIEW_INTERVAL_MS) ?? 300_000;
const dataDir = resolveDefaultDataDir();
const runRegistry = new Set<string>();
const operationQueue = new AsyncOperationQueue();
const allowRealNotifications = process.env.WATCHTOWER_ALLOW_REAL_NOTIFICATIONS === '1';
const authRequired = Boolean(process.env.WATCHTOWER_WEB_TOKEN?.trim());
const allowedHostsConfigured = Boolean(process.env.WATCHTOWER_WEB_ALLOWED_HOSTS?.trim());
assertSafeWebExposure({ host, authRequired, allowedHostsConfigured });
const allowOpenClawPersonaSync = process.env.WATCHTOWER_ALLOW_OPENCLAW_PERSONA_SYNC === '1';
const multiChannelSetup = createMultiChannelNotificationSetup({ allowRealNotifications });
const notificationPort = multiChannelSetup.compositePort;
const aiReviewer = createAiReviewer();

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('WATCHTOWER_WEB_PORT must be an integer from 1 to 65535');
}

const controller = new WatchtowerController({
  dataDir,
  runRegistry,
  allowRealNotifications,
  notificationPort,
  autoFlushNotifications: multiChannelSetup.autoFlushNotifications,
  aiReviewer,
});
const worker = new WatchtowerWorker({
  dataDir,
  logger: logJson,
  runRegistry,
  notificationPort,
  autoFlushNotifications: multiChannelSetup.autoFlushNotifications,
  aiReviewer,
  aiReviewIntervalMs,
  operationQueue,
});
const server = createWatchtowerHttpServer({
  dataDir,
  controller,
  worker,
  allowRealNotifications,
  weixinNotificationsConfigured: multiChannelSetup.weixinConfigured,
  aiReviewerConfigured: Boolean(aiReviewer),
  allowOpenClawPersonaSync,
  openClawWorkspaceDir: process.env.WATCHTOWER_OPENCLAW_WORKSPACE_DIR,
  operationQueue,
});

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Watchtower service is already running on http://${host}:${port}`);
    console.error('Open that URL in your browser, or stop the old service terminal before starting a new one.');
    process.exit(1);
  }
  throw error;
});

server.listen(port, host, () => {
  logJson({
    level: 'info',
    message: 'service started',
    data: { url: `http://${host}:${port}`, dataDir, pollMs, aiReviewIntervalMs, allowRealNotifications, authRequired, allowOpenClawPersonaSync, weixinNotifications: multiChannelSetup.weixinConfigured, webhookNotifications: multiChannelSetup.webhookConfigured, barkNotifications: multiChannelSetup.barkConfigured, autoFlushNotifications: multiChannelSetup.autoFlushNotifications, aiReviewer: Boolean(aiReviewer) },
  });
  worker.start({ pollMs });
});

process.once('SIGINT', stop);
process.once('SIGTERM', stop);

let stopping = false;

function createAiReviewer(): OpenClawAiReviewer | undefined {
  if (process.env.WATCHTOWER_AI_REVIEWER !== 'openclaw') {
    logJson({ level: 'info', message: 'AI reviewer disabled; review-enabled tasks will wait until reviewer is configured' });
    return undefined;
  }
  if (process.env.WATCHTOWER_ALLOW_OPENCLAW_AI_REVIEWER !== '1') {
    logJson({ level: 'warn', message: 'OpenClaw AI reviewer disabled; set WATCHTOWER_ALLOW_OPENCLAW_AI_REVIEWER=1 only after accepting tool-agent prompt-injection risk' });
    return undefined;
  }
  return new OpenClawAiReviewer({
    openclawBin: process.env.OPENCLAW_BIN,
    sessionKey: process.env.WATCHTOWER_AI_REVIEW_SESSION ?? 'watchtower-ai-review',
    timeoutMs: parseOptionalPositiveInteger(process.env.WATCHTOWER_AI_REVIEW_TIMEOUT_MS, 'WATCHTOWER_AI_REVIEW_TIMEOUT_MS') ?? 120_000,
  });
}

async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  server.close((error) => {
    if (error) logJson({ level: 'error', message: 'HTTP server close failed', data: error.message });
  });
  await worker.stop();
  controller.close();
  logJson({ level: 'info', message: 'service stopped' });
  process.exit(0);
}

function parseOptionalPositiveInteger(value: string | undefined, name = 'WATCHTOWER_AI_REVIEW_INTERVAL_MS'): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer`);
  return parsed;
}

function logJson(log: WorkerLog): void {
  console.log(JSON.stringify({
    at: new Date().toISOString(),
    level: log.level,
    message: log.message,
    data: log.data,
  }));
}
