#!/usr/bin/env node
import { resolveDefaultDataDir } from './paths.js';
import { WatchtowerWorker, type WorkerLog } from './worker.js';

const dataDir = resolveDefaultDataDir();
const pollMs = Number(process.env.WATCHTOWER_WORKER_POLL_MS ?? '30000');
const once = process.argv.includes('--once');

const worker = new WatchtowerWorker({
  dataDir,
  logger: logJson,
});

if (once) {
  const summary = await worker.runDueOnce();
  logJson({ level: 'info', message: 'worker once complete', data: summary });
} else {
  worker.start({ pollMs });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

async function stop(): Promise<void> {
  await worker.stop();
  logJson({ level: 'info', message: 'worker stopped' });
}

function logJson(log: WorkerLog): void {
  const line = JSON.stringify({
    at: new Date().toISOString(),
    ...log,
  });
  const stream = log.level === 'error' ? process.stderr : process.stdout;
  stream.write(`${line}\n`);
}
