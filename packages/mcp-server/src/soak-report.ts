#!/usr/bin/env node
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { MonitorState, MonitorTask, OutboxStatus, TaskFile } from '@watchtower-mcp/core';

export interface SoakReport {
  ok: boolean;
  dataDir: string;
  taskCount: number;
  nonNoopTaskCount: number;
  runCount: number;
  errorRunCount: number;
  deliveryFailureCount: number;
  pendingOutboxCount: number;
  failedOutboxCount: number;
  reviewOutboxCount: number;
  duplicateOutboxIdCount: number;
  seenEventCount: number;
  stateSizeBytes: number;
  failures: string[];
  tasks: SoakTaskReport[];
}

export interface SoakTaskReport {
  taskId: string;
  name: string;
  sourceType: string;
  notificationChannel: string;
  baselineEstablished: boolean;
  runCount: number;
  errorRunCount: number;
  lastError?: string;
  outboxCount: number;
  seenEventCount: number;
}

export async function analyzeSoakRun(dataDir: string): Promise<SoakReport> {
  const resolvedDir = resolve(dataDir);
  const [taskFile, state] = await Promise.all([
    readJson<TaskFile>(resolve(resolvedDir, 'tasks.json')),
    readJson<MonitorState>(resolve(resolvedDir, 'state.json')),
  ]);
  const stateSizeBytes = await stat(resolve(resolvedDir, 'state.json')).then((value) => value.size).catch(() => 0);
  const taskReports = taskFile.tasks.map((task) => taskReport(task, state));
  const allOutbox = Object.values(state.taskRuns).flatMap((run) => run.outbox ?? []);
  const outboxIds = allOutbox.map((item) => item.id);
  const duplicateOutboxIdCount = outboxIds.length - new Set(outboxIds).size;
  const failures = reportFailures(taskFile.tasks, taskReports, duplicateOutboxIdCount);

  return {
    ok: failures.length === 0,
    dataDir: resolvedDir,
    taskCount: taskFile.tasks.length,
    nonNoopTaskCount: taskFile.tasks.filter((task) => task.notification.channel !== 'noop').length,
    runCount: sum(taskReports, 'runCount'),
    errorRunCount: sum(taskReports, 'errorRunCount'),
    deliveryFailureCount: Object.values(state.taskRuns).flatMap((run) => run.runHistory ?? []).reduce((total, run) => total + run.deliveryFailures, 0),
    pendingOutboxCount: countOutbox(allOutbox, ['pending']),
    failedOutboxCount: countOutbox(allOutbox, ['failed']),
    reviewOutboxCount: countOutbox(allOutbox, ['review_pending', 'review_failed', 'review_rejected']),
    duplicateOutboxIdCount,
    seenEventCount: sum(taskReports, 'seenEventCount'),
    stateSizeBytes,
    failures,
    tasks: taskReports,
  };
}

function taskReport(task: MonitorTask, state: MonitorState): SoakTaskReport {
  const run = state.taskRuns[task.id];
  const runHistory = run?.runHistory ?? [];
  return {
    taskId: task.id,
    name: task.name,
    sourceType: task.source.type,
    notificationChannel: task.notification.channel,
    baselineEstablished: run?.baselineEstablished === true,
    runCount: runHistory.length,
    errorRunCount: runHistory.filter((entry) => entry.status === 'error').length,
    lastError: run?.lastError,
    outboxCount: run?.outbox.length ?? 0,
    seenEventCount: run?.seenEventIds.length ?? 0,
  };
}

function reportFailures(tasks: MonitorTask[], reports: SoakTaskReport[], duplicateOutboxIdCount: number): string[] {
  const failures: string[] = [];
  const nonNoop = tasks.filter((task) => task.notification.channel !== 'noop');
  if (nonNoop.length > 0) failures.push(`${nonNoop.length} task(s) are not using noop notifications`);
  for (const report of reports) {
    if (report.runCount === 0) failures.push(`${report.taskId} did not run`);
    if (report.errorRunCount > 0) failures.push(`${report.taskId} has ${report.errorRunCount} error run(s)`);
    if (!report.baselineEstablished) failures.push(`${report.taskId} did not establish baseline`);
  }
  if (duplicateOutboxIdCount > 0) failures.push(`${duplicateOutboxIdCount} duplicate outbox id(s) found`);
  return failures;
}

function countOutbox(items: Array<{ status: OutboxStatus }>, statuses: OutboxStatus[]): number {
  const wanted = new Set(statuses);
  return items.filter((item) => wanted.has(item.status)).length;
}

function sum<T>(items: T[], key: keyof T): number {
  return items.reduce((total, item) => total + (typeof item[key] === 'number' ? item[key] as number : 0), 0);
}

async function readJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, 'utf8')) as T;
}

async function main(): Promise<void> {
  const dataDir = process.argv[2];
  if (!dataDir) throw new Error('Usage: node dist/src/soak-report.js <soak-data-dir>');
  const report = await analyzeSoakRun(dataDir);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
