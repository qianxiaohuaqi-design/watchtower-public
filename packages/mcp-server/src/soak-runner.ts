#!/usr/bin/env node
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { JsonFileStore, type MonitorTask, type TaskFile } from '@watchtower-mcp/core';
import { AsyncOperationQueue } from './operation-queue.js';
import { resolveWorkspaceRoot } from './paths.js';
import { analyzeSoakRun } from './soak-report.js';
import { WatchtowerWorker, type WorkerLog } from './worker.js';

const DEFAULT_DURATION_MS = 60 * 60 * 1000;
const DEFAULT_POLL_MS = 5 * 60 * 1000;

export interface SoakRunnerOptions {
  now?: () => Date;
  durationMs?: number;
  pollMs?: number;
  dataDir?: string;
  xiaohongshuTargets?: string[];
}

export function buildNoopSoakTasks(now: Date, xiaohongshuTargets: string[] = []): MonitorTask[] {
  const timestamp = now.toISOString();
  const base = {
    enabled: true,
    profile: 'test' as const,
    schedule: { intervalMs: DEFAULT_POLL_MS },
    filters: { keywords: [] },
    scan: { body: true, comments: false, images: false, ocr: false },
    ai: { strategy: 'rules_only' as const },
    notification: { channel: 'noop' },
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  const tasks: MonitorTask[] = [
    {
      ...base,
      id: 'soak-rss-hn',
      name: 'Soak RSS Hacker News',
      source: { type: 'agent-reach:rss', target: 'https://hnrss.org/frontpage' },
    },
    {
      ...base,
      id: 'soak-web-example',
      name: 'Soak Web Example',
      source: { type: 'agent-reach:web', target: 'https://example.com/' },
    },
  ];

  tasks.push(...xiaohongshuTargets.map((target, index) => ({
    ...base,
    id: `soak-xhs-${index + 1}`,
    name: `Soak Xiaohongshu ${index + 1}`,
    source: { type: 'agent-reach:xiaohongshu', target },
  })));

  return tasks;
}

async function main(): Promise<void> {
  const options = optionsFromEnv();
  const dataDir = options.dataDir ?? resolve(resolveWorkspaceRoot(), 'data', 'soak-runs', safeTimestamp(new Date()));
  await mkdir(dataDir, { recursive: true });
  await seedTasks(dataDir, buildNoopSoakTasks(options.now?.() ?? new Date(), options.xiaohongshuTargets));

  const worker = new WatchtowerWorker({
    dataDir,
    logger: logJson,
    operationQueue: new AsyncOperationQueue(),
  });
  const durationMs = options.durationMs ?? DEFAULT_DURATION_MS;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const startedAt = Date.now();
  const deadline = startedAt + durationMs;
  let runs = 0;

  logJson({
    level: 'info',
    message: 'noop soak started',
    data: { dataDir, durationMs, pollMs, xiaohongshuTargets: options.xiaohongshuTargets?.length ?? 0 },
  });

  do {
    runs += 1;
    const summary = await worker.runDueOnce();
    logJson({ level: 'info', message: 'noop soak tick complete', data: { runs, summary } });
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(pollMs, remaining));
  } while (Date.now() < deadline);

  const statePath = resolve(dataDir, 'state.json');
  const stateSize = await stat(statePath).then((value) => value.size).catch(() => 0);
  const report = await analyzeSoakRun(dataDir);
  await writeFile(resolve(dataDir, 'soak-report.json'), `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  logJson({
    level: report.ok ? 'info' : 'warn',
    message: 'noop soak complete',
    data: { dataDir, runs, elapsedMs: Date.now() - startedAt, stateSize, reportPath: resolve(dataDir, 'soak-report.json'), reportOk: report.ok, failures: report.failures },
  });
  if (!report.ok) process.exitCode = 1;
}

function optionsFromEnv(): SoakRunnerOptions {
  return {
    durationMs: positiveIntegerFromEnv('WATCHTOWER_SOAK_DURATION_MS'),
    pollMs: positiveIntegerFromEnv('WATCHTOWER_SOAK_POLL_MS'),
    dataDir: process.env.WATCHTOWER_SOAK_DATA_DIR?.trim() || undefined,
    xiaohongshuTargets: envList(process.env.WATCHTOWER_SOAK_XHS_TARGETS),
  };
}

async function seedTasks(dataDir: string, tasks: MonitorTask[]): Promise<void> {
  const taskStore = new JsonFileStore<TaskFile>(resolve(dataDir, 'tasks.json'), { tasks: [] });
  const existing = await taskStore.load();
  if (existing.tasks.length > 0) return;
  await taskStore.save({ tasks });
  await writeFile(resolve(dataDir, 'README.txt'), [
    'Watchtower noop soak run data.',
    'This directory is disposable and uses notification.channel=noop.',
    'Delete it after copying any debugging evidence you need.',
    '',
  ].join('\n'), { mode: 0o600 });
}

function positiveIntegerFromEnv(name: string): number | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
  return value;
}

function envList(value: string | undefined): string[] {
  return (value ?? '').split(',').map((item) => item.trim()).filter(Boolean);
}

function safeTimestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function logJson(log: WorkerLog): void {
  const line = JSON.stringify({ at: new Date().toISOString(), ...log });
  const stream = log.level === 'error' ? process.stderr : process.stdout;
  stream.write(`${line}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
