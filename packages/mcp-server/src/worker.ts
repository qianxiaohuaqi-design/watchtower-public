import {
  MonitorEngine,
  type AiModelConfigFile,
  type AiReviewer,
  type AiReviewRunResult,
  type AiReviewTask,
  type AiReviewTaskFile,
  type MonitorTask,
  type MonitorState,
  type NotificationPort,
  type OutboxItem,
  type RunResult,
  type SourceAdapter,
  type Store,
  type TaskFile,
} from '@watchtower-mcp/core';
import { createDefaultAdapters } from './adapter-registry.js';
import { createReviewerForAiReviewTask } from './model-api-ai-reviewer.js';
import { AsyncOperationQueue } from './operation-queue.js';
import { createWatchtowerStores } from './storage.js';

export interface WatchtowerWorkerOptions {
  dataDir: string;
  adapters?: Record<string, SourceAdapter>;
  notificationPort?: NotificationPort;
  now?: () => Date;
  logger?: (message: WorkerLog) => void;
  runRegistry?: Set<string>;
  autoFlushNotifications?: boolean;
  aiReviewer?: AiReviewer;
  aiReviewIntervalMs?: number;
  operationQueue?: AsyncOperationQueue;
}

export interface WorkerRunSummary {
  checkedAt: string;
  dueTaskCount: number;
  skippedTaskCount: number;
  results: RunResult[];
  review?: AiReviewRunResult;
}

export interface WorkerLog {
  level: 'info' | 'warn' | 'error';
  message: string;
  data?: unknown;
}

export interface WorkerStatus {
  running: boolean;
  pollMs?: number;
  startedAt?: string;
  lastCheck?: WorkerHealthCheck;
}

export interface WorkerHealthCheck {
  checkedAt: string;
  dueTaskCount: number;
  skippedTaskCount: number;
  resultCount: number;
  errorCount: number;
  reviewedCount?: number;
  reviewDeferredCount?: number;
  reviewFailureCount?: number;
  reviewDeliveredCount?: number;
  reviewDeliveryFailureCount?: number;
}

export class WatchtowerWorker {
  private readonly taskStore: Store<TaskFile>;
  private readonly aiReviewTaskStore: Store<AiReviewTaskFile>;
  private readonly aiModelConfigStore: Store<AiModelConfigFile>;
  private readonly stateStore: Store<MonitorState>;
  private readonly engine: MonitorEngine;
  private readonly now: () => Date;
  private readonly logger: (message: WorkerLog) => void;
  private readonly aiReviewIntervalMs: number;
  private readonly aiReviewer?: AiReviewer;
  private readonly operationQueue?: AsyncOperationQueue;
  private timer?: NodeJS.Timeout;
  private statusSnapshot: WorkerStatus = { running: false };
  private readonly lastAiReviewByTask = new Map<string, Date>();
  private currentRun?: Promise<WorkerRunSummary>;

  constructor(options: WatchtowerWorkerOptions) {
    this.now = options.now ?? (() => new Date());
    this.logger = options.logger ?? (() => {});
    this.aiReviewIntervalMs = normalizeAiReviewIntervalMs(options.aiReviewIntervalMs);
    this.aiReviewer = options.aiReviewer;
    this.operationQueue = options.operationQueue;
    const stores = createWatchtowerStores({ dataDir: options.dataDir });
    this.taskStore = stores.taskStore;
    this.aiReviewTaskStore = stores.aiReviewTaskStore;
    this.aiModelConfigStore = stores.aiModelConfigStore;
    this.stateStore = stores.stateStore;
    this.engine = new MonitorEngine({
      taskStore: this.taskStore,
      stateStore: this.stateStore,
      adapters: options.adapters ?? createDefaultAdapters(),
      notificationPort: options.notificationPort ?? new NoopNotificationPort(),
      autoFlushNotifications: options.autoFlushNotifications ?? false,
      aiReviewer: options.aiReviewer,
      now: this.now,
      runRegistry: options.runRegistry,
    });
  }

  async runDueOnce(): Promise<WorkerRunSummary> {
    if (this.currentRun) {
      this.logger({ level: 'warn', message: 'worker tick skipped because previous tick is still running' });
      return this.currentRun;
    }
    const run = this.operationQueue
      ? this.operationQueue.run(() => this.runDueOnceUnlocked())
      : this.runDueOnceUnlocked();
    this.currentRun = run;
    try {
      return await run;
    } finally {
      if (this.currentRun === run) this.currentRun = undefined;
    }
  }

  private async runDueOnceUnlocked(): Promise<WorkerRunSummary> {
    const [taskFile, state] = await Promise.all([this.taskStore.load(), this.stateStore.load()]);
    const checkedAt = this.now();
    const dueTasks = taskFile.tasks.filter((task) => task.enabled && isTaskDue(state, task.id, task.schedule.intervalMs, checkedAt));
    const results: RunResult[] = [];

    for (const task of dueTasks) {
      const result = await this.engine.runOnce(task.id);
      results.push(result);
      this.logger({
        level: result.status === 'error' ? 'warn' : 'info',
        message: `task ${task.id} run ${result.status}`,
        data: result,
      });
    }
    const review = await this.reviewIfDue(checkedAt, taskFile.tasks);
    this.statusSnapshot = {
      ...this.statusSnapshot,
      lastCheck: {
        checkedAt: checkedAt.toISOString(),
        dueTaskCount: dueTasks.length,
        skippedTaskCount: taskFile.tasks.filter((task) => task.enabled).length - dueTasks.length,
        resultCount: results.length,
        errorCount: results.filter((result) => result.status === 'error').length,
        reviewedCount: review?.reviewed,
        reviewDeferredCount: review?.deferred,
        reviewFailureCount: review?.failures,
        reviewDeliveredCount: review?.delivered,
        reviewDeliveryFailureCount: review?.deliveryFailures,
      },
    };

    return {
      checkedAt: checkedAt.toISOString(),
      dueTaskCount: dueTasks.length,
      skippedTaskCount: taskFile.tasks.filter((task) => task.enabled).length - dueTasks.length,
      results,
      review,
    };
  }

  start(options: { pollMs?: number } = {}): void {
    this.stopTimer();
    const pollMs = normalizePollMs(options.pollMs);
    this.statusSnapshot = { running: true, pollMs, startedAt: this.now().toISOString() };
    this.logger({ level: 'info', message: `worker started`, data: { pollMs } });
    const tick = async () => {
      try {
        await this.runDueOnce();
      } catch (error) {
        this.logger({ level: 'error', message: 'worker tick failed', data: safeErrorMessage(error) });
      }
    };
    void tick();
    this.timer = setInterval(() => void tick(), pollMs);
  }

  async stop(): Promise<void> {
    this.stopTimer();
    const currentRun = this.currentRun;
    this.statusSnapshot = { ...this.statusSnapshot, running: false };
    if (currentRun) {
      this.logger({ level: 'info', message: 'worker stopping after current tick completes' });
      try {
        await currentRun;
      } catch {
        // The tick already logs its own failure path; shutdown should still continue.
      }
    }
    this.closeStores();
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private closeStores(): void {
    this.taskStore.close?.();
    this.aiReviewTaskStore.close?.();
    this.aiModelConfigStore.close?.();
    this.stateStore.close?.();
  }

  status(): WorkerStatus {
    return { ...this.statusSnapshot };
  }

  private async reviewIfDue(checkedAt: Date, tasks: MonitorTask[]): Promise<AiReviewRunResult | undefined> {
    const [reviewFile, modelFile] = await Promise.all([this.aiReviewTaskStore.load(), this.aiModelConfigStore.load()]);
    const configuredReviewTasks = reviewFile.reviewTasks.filter((task) => task.enabled);
    if (configuredReviewTasks.length > 0) {
      const due = configuredReviewTasks.filter((reviewTask) => {
        const intervalMs = reviewTask.intervalMs ?? this.aiReviewIntervalMs;
        const last = this.lastAiReviewByTask.get(`review-task:${reviewTask.id}`);
        return !last || checkedAt.getTime() - last.getTime() >= intervalMs;
      });
      if (due.length === 0) return undefined;
      let combined: AiReviewRunResult | undefined;
      for (const reviewTask of due) {
        this.lastAiReviewByTask.set(`review-task:${reviewTask.id}`, checkedAt);
        await this.applyAiReviewTask(reviewTask);
        const review = await this.engine.reviewPendingOutbox({
          taskIds: reviewTask.taskIds,
          aiReviewer: createReviewerForAiReviewTask(reviewTask, modelFile.modelConfigs, this.aiReviewer),
        });
        combined = combineReviewResults(combined, review);
      }
      if (combined && (combined.reviewed > 0 || combined.failures > 0 || combined.delivered > 0 || combined.deliveryFailures > 0)) {
        this.logger({
          level: combined.failures > 0 || combined.deliveryFailures > 0 ? 'warn' : 'info',
          message: 'AI review task run completed',
          data: combined,
        });
      }
      return combined;
    }

    const dueReviewTaskIds = tasks
      .filter((task) => task.enabled && task.ai.review?.enabled === true)
      .filter((task) => {
        const intervalMs = task.ai.review?.intervalMs ?? this.aiReviewIntervalMs;
        const last = this.lastAiReviewByTask.get(task.id);
        return !last || checkedAt.getTime() - last.getTime() >= intervalMs;
      })
      .map((task) => task.id);
    if (dueReviewTaskIds.length === 0) {
      return undefined;
    }
    for (const taskId of dueReviewTaskIds) this.lastAiReviewByTask.set(taskId, checkedAt);
    const review = await this.engine.reviewPendingOutbox({ taskIds: dueReviewTaskIds });
    if (review.reviewed > 0 || review.failures > 0 || review.delivered > 0 || review.deliveryFailures > 0) {
      this.logger({
        level: review.failures > 0 || review.deliveryFailures > 0 ? 'warn' : 'info',
        message: 'AI review run completed',
        data: review,
      });
    }
    return review;
  }

  private async applyAiReviewTask(reviewTask: AiReviewTask): Promise<void> {
    const taskFile = await this.taskStore.load();
    let changed = false;
    taskFile.tasks = taskFile.tasks.map((task) => {
      if (!reviewTask.taskIds.includes(task.id)) return task;
      changed = true;
      return {
        ...task,
        ai: {
          strategy: 'rules_only',
          review: {
            enabled: true,
            ...(reviewTask.instructions ? { instructions: reviewTask.instructions } : {}),
            ...(reviewTask.intervalMs === undefined ? {} : { intervalMs: reviewTask.intervalMs }),
            ...(reviewTask.maxItemsPerRun === undefined ? {} : { maxItemsPerRun: reviewTask.maxItemsPerRun }),
            ...(reviewTask.maxItemsPerDay === undefined ? {} : { maxItemsPerDay: reviewTask.maxItemsPerDay }),
            ...(reviewTask.maxItemsPerMonth === undefined ? {} : { maxItemsPerMonth: reviewTask.maxItemsPerMonth }),
            ...(reviewTask.mode ? { mode: reviewTask.mode } : {}),
            ...(reviewTask.onError ? { onError: reviewTask.onError } : {}),
          },
        },
      };
    });
    if (changed) await this.taskStore.save(taskFile);
  }
}

function combineReviewResults(left: AiReviewRunResult | undefined, right: AiReviewRunResult): AiReviewRunResult {
  if (!left) return right;
  return {
    checkedAt: right.checkedAt,
    reviewed: left.reviewed + right.reviewed,
    deferred: left.deferred + right.deferred,
    approved: left.approved + right.approved,
    rejected: left.rejected + right.rejected,
    failures: left.failures + right.failures,
    delivered: left.delivered + right.delivered,
    deliveryFailures: left.deliveryFailures + right.deliveryFailures,
    taskIds: [...new Set([...left.taskIds, ...right.taskIds])],
  };
}

class NoopNotificationPort implements NotificationPort {
  async send(_items: OutboxItem[]): Promise<void> {}
}

const MAX_BACKOFF_STEPS = 4;

function isTaskDue(state: MonitorState, taskId: string, intervalMs: number, now: Date): boolean {
  const run = state.taskRuns[taskId];
  const lastRunAt = run?.lastRunAt;
  if (!lastRunAt) return true;
  const parsed = Date.parse(lastRunAt);
  if (Number.isNaN(parsed)) return true;
  return now.getTime() - parsed >= effectiveIntervalMs(taskId, intervalMs, run);
}

/**
 * 实际运行间隔 = 基础间隔 × 失败退避倍数 + 每个任务固定的随机偏移。
 *
 * - 固定随机偏移（WATCHTOWER_TASK_JITTER_MS）：避免多个任务在同一秒一起开跑，
 *   那种整齐划一的节奏最容易被平台判定成机器人。
 * - 失败指数退避：连续失败时按 2^n 拉长间隔（最多 x16），给平台留冷却时间。
 */
function effectiveIntervalMs(
  taskId: string,
  intervalMs: number,
  run?: MonitorState['taskRuns'][string],
): number {
  const base = Math.max(1_000, intervalMs);
  const failures = Math.max(0, Math.min(run?.consecutiveFailures ?? 0, MAX_BACKOFF_STEPS));
  const backoff = failures > 0 ? 2 ** failures : 1;
  return Math.round(base * backoff) + stableJitterMs(taskId);
}

function stableJitterMs(taskId: string): number {
  const range = positiveEnvInt('WATCHTOWER_TASK_JITTER_MS');
  if (range <= 0) return 0;
  let hash = 0;
  for (let index = 0; index < taskId.length; index += 1) {
    hash = (hash * 31 + taskId.charCodeAt(index)) >>> 0;
  }
  return hash % range;
}

function positiveEnvInt(name: string): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return 0;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

function normalizePollMs(pollMs: number | undefined): number {
  if (pollMs === undefined) return 30_000;
  if (!Number.isInteger(pollMs) || pollMs < 1_000) throw new Error('pollMs must be an integer >= 1000');
  return pollMs;
}

function normalizeAiReviewIntervalMs(intervalMs: number | undefined): number {
  if (intervalMs === undefined) return 300_000;
  if (!Number.isInteger(intervalMs) || intervalMs < 60_000) throw new Error('aiReviewIntervalMs must be an integer >= 60000');
  return intervalMs;
}

function safeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500);
}
