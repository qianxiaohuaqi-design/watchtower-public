import { createHash } from 'node:crypto';
import type {
  AiReviewer,
  MonitorState,
  MonitorSource,
  MonitorRunState,
  MonitorTask,
  NotificationItemSendResult,
  NotificationPort,
  NotificationConfig,
  NormalizedEvent,
  OutboxItem,
  RunHistoryEntry,
  RunResult,
  SourceAdapter,
  Store,
  TaskFile,
  TaskRunState,
} from './types.js';

export const EMPTY_TASK_FILE: TaskFile = { tasks: [] };
export const EMPTY_MONITOR_STATE: MonitorState = { taskRuns: {} };
const MAX_RUN_HISTORY = 50;
const MAX_SEEN_EVENT_IDS_PER_MONITOR = 5_000;
const MAX_NOTIFIED_EVENT_KEYS = 5_000;
const MAX_NOTIFICATION_HISTORY = 200;
const MAX_REVIEW_HISTORY = 200;
const MAX_RETAINED_REJECTED_OUTBOX = 200;
const MAX_RETAINED_EXHAUSTED_FAILED_OUTBOX = 200;

export interface MonitorEngineOptions {
  taskStore: Store<TaskFile>;
  stateStore: Store<MonitorState>;
  adapters: Record<string, SourceAdapter>;
  notificationPort: NotificationPort;
  autoFlushNotifications?: boolean;
  aiReviewer?: AiReviewer;
  now?: () => Date;
  runRegistry?: Set<string>;
}

export interface FlushOutboxOptions {
  limit?: number;
  ids?: string[];
  messageBatch?: NotificationConfig['messageBatch'];
}

export interface ReviewPendingOptions {
  taskIds?: string[];
  aiReviewer?: AiReviewer;
}

export interface AiReviewRunResult {
  checkedAt: string;
  reviewed: number;
  deferred: number;
  approved: number;
  rejected: number;
  failures: number;
  delivered: number;
  deliveryFailures: number;
  taskIds: string[];
}

export class MonitorEngine {
  private readonly running: Set<string>;
  private readonly now: () => Date;

  constructor(private readonly options: MonitorEngineOptions) {
    this.running = options.runRegistry ?? new Set();
    this.now = options.now ?? (() => new Date());
  }

  async runOnce(taskId: string): Promise<RunResult> {
    const startedAt = this.now().toISOString();
    if (this.running.has(taskId)) {
      return withRunTiming(emptyResult(taskId, 'skipped'), startedAt, this.now().toISOString());
    }
    this.running.add(taskId);
    try {
      const taskFile = await this.options.taskStore.load();
      const task = taskFile.tasks.find((item) => item.id === taskId);
      if (!task || !task.enabled) return withRunTiming(emptyResult(taskId, 'skipped'), startedAt, this.now().toISOString());

      const state = await this.options.stateStore.load();
      const runState = getTaskRunState(state, taskId);
      migrateLegacyMonitorRuns(task, runState);

      try {
        const fetched = await this.fetchTaskEvents(task, runState);
        const result = processFetchedEvents(task, runState, fetched.events, this.now());
        runState.lastRunAt = this.now().toISOString();
        runState.lastError = fetched.errors.length > 0 ? summarizeMonitorErrors(fetched.errors, true) : undefined;
        runState.consecutiveFailures = 0;
        const delivery = await this.flushAfterRun(task, runState);
        const runResult: RunResult = {
          taskId,
          status: 'ok',
          fetched: fetched.events.length,
          baselineAdded: result.baselineAdded,
          queued: result.queued,
          delivered: delivery.delivered,
          deliveryFailures: delivery.deliveryFailures,
          error: runState.lastError,
        };
        recordRunHistory(runState, withRunTiming(runResult, startedAt, runState.lastRunAt));
        compactTaskRunState(runState);
        state.taskRuns[taskId] = runState;
        await this.options.stateStore.save(state);
        return runResult;
      } catch (error) {
        runState.lastRunAt = this.now().toISOString();
        runState.lastError = safeErrorMessage(error);
        runState.consecutiveFailures += 1;
        recordRunHistory(runState, withRunTiming({
          ...emptyResult(taskId, 'error'),
          error: runState.lastError,
        }, startedAt, runState.lastRunAt));
        compactTaskRunState(runState);
        state.taskRuns[taskId] = runState;
        await this.options.stateStore.save(state);
        return {
          ...emptyResult(taskId, 'error'),
          error: runState.lastError,
        };
      }
    } finally {
      this.running.delete(taskId);
    }
  }

  async flushOutbox(taskId: string, options: FlushOutboxOptions = {}): Promise<{ delivered: number; deliveryFailures: number }> {
    const state = await this.options.stateStore.load();
    const runState = getTaskRunState(state, taskId);
    const result = await this.flushOutboxForState(runState, options);
    compactTaskRunState(runState);
    state.taskRuns[taskId] = runState;
    await this.options.stateStore.save(state);
    return result;
  }

  async reviewPendingOutbox(options: ReviewPendingOptions = {}): Promise<AiReviewRunResult> {
    const checkedAt = this.now().toISOString();
    const [taskFile, state] = await Promise.all([this.options.taskStore.load(), this.options.stateStore.load()]);
    const taskIds = new Set(options.taskIds);
    const reviewDate = checkedAt.slice(0, 10);
    const reviewMonth = checkedAt.slice(0, 7);
    const tasks = taskFile.tasks.filter((task) => (
      task.enabled
      && isAiReviewEnabled(task)
      && (taskIds.size === 0 || taskIds.has(task.id))
    ));
    let deferred = 0;
    const reviewItems = tasks.flatMap((task) => {
      const runState = state.taskRuns[task.id];
      const items = (runState?.outbox ?? [])
        .filter((item) => item.status === 'review_pending' || item.status === 'review_failed')
        .map((item) => ({ task, item }));
      const limit = reviewItemLimitForTask(task, runState, reviewDate, reviewMonth);
      if (limit === undefined) return items;
      deferred += Math.max(0, items.length - limit);
      return items.slice(0, limit);
    });
    if (reviewItems.length === 0) {
      return emptyReviewResult(checkedAt, tasks.map((task) => task.id), deferred);
    }

    const aiReviewer = options.aiReviewer ?? this.options.aiReviewer;
    if (!aiReviewer) {
      markReviewFailures(reviewItems, state, 'AI reviewer is not configured', this.now());
      const delivery = await this.flushReviewedPendingItems(reviewItems, state);
      compactTaskStates(state);
      await this.options.stateStore.save(state);
      return {
        ...emptyReviewResult(checkedAt, tasks.map((task) => task.id), deferred),
        reviewed: reviewItems.length,
        failures: reviewItems.length,
        delivered: delivery.delivered,
        deliveryFailures: delivery.deliveryFailures,
      };
    }

    try {
      recordReviewUsage(reviewItems, state, reviewDate, reviewMonth);
      const decisions = await aiReviewer.review(reviewItems);
      const byId = new Map(decisions.map((decision) => [decision.itemId, decision]));
      let approved = 0;
      let rejected = 0;
      for (const { task, item } of reviewItems) {
        const decision = byId.get(item.id);
        if (!decision) {
          updateReviewedItem(state, task.id, item.id, {
            status: task.ai.review?.onError === 'send_by_rules' ? 'pending' : 'review_failed',
            reason: 'AI reviewer returned no decision',
            reviewer: 'ai-reviewer',
            promptVersion: aiReviewPromptVersion(task),
          }, this.now());
          continue;
        }
        updateReviewedItem(state, task.id, item.id, {
          status: decision.approved ? 'pending' : 'review_rejected',
          reason: decision.reason,
          reviewer: 'ai-reviewer',
          decision: decision.approved ? 'approved' : 'rejected',
          promptVersion: aiReviewPromptVersion(task),
        }, this.now());
        if (decision.approved) approved += 1;
        else rejected += 1;
      }

      let delivered = 0;
      let deliveryFailures = 0;
      const delivery = await this.flushReviewedPendingItems(reviewItems, state);
      delivered += delivery.delivered;
      deliveryFailures += delivery.deliveryFailures;

      compactTaskStates(state);
      await this.options.stateStore.save(state);
      return {
        checkedAt,
        reviewed: reviewItems.length,
        deferred,
        approved,
        rejected,
        failures: reviewItems.length - approved - rejected,
        delivered,
        deliveryFailures,
        taskIds: tasks.map((task) => task.id),
      };
    } catch (error) {
      markReviewFailures(reviewItems, state, safeErrorMessage(error), this.now());
      const delivery = await this.flushReviewedPendingItems(reviewItems, state);
      compactTaskStates(state);
      await this.options.stateStore.save(state);
      return {
        ...emptyReviewResult(checkedAt, tasks.map((task) => task.id), deferred),
        reviewed: reviewItems.length,
        failures: reviewItems.length,
        delivered: delivery.delivered,
        deliveryFailures: delivery.deliveryFailures,
      };
    }
  }

  private async flushReviewedPendingItems(
    reviewItems: Array<{ task: MonitorTask; item: OutboxItem }>,
    state: MonitorState,
  ): Promise<{ delivered: number; deliveryFailures: number }> {
    if (!this.options.autoFlushNotifications) return { delivered: 0, deliveryFailures: 0 };
    const itemIdsByTask = new Map<string, { task: MonitorTask; ids: Set<string> }>();
    for (const { task, item } of reviewItems) {
      if (task.notification.channel !== 'weixin') continue;
      const group = itemIdsByTask.get(task.id) ?? { task, ids: new Set<string>() };
      group.ids.add(item.id);
      itemIdsByTask.set(task.id, group);
    }

    let delivered = 0;
    let deliveryFailures = 0;
    for (const { task, ids } of itemIdsByTask.values()) {
      const runState = getTaskRunState(state, task.id);
      const pendingIds = runState.outbox
        .filter((item) => ids.has(item.id) && item.status === 'pending')
        .map((item) => item.id);
      if (pendingIds.length === 0) continue;
      const batch = task.notification.messageBatch;
      const flush = await this.flushOutboxForState(runState, {
        ids: pendingIds,
        ...(batch?.mode && batch.mode !== 'immediate' ? { messageBatch: batch } : {}),
      });
      delivered += flush.delivered;
      deliveryFailures += flush.deliveryFailures;
    }
    return { delivered, deliveryFailures };
  }

  private async flushOutboxForState(
    runState: TaskRunState,
    options: FlushOutboxOptions,
  ): Promise<{ delivered: number; deliveryFailures: number }> {
    const now = this.now();
    const dueItems = applyMessageBatch(runState.outbox
      .filter((item) => item.status === 'pending' || item.status === 'failed')
      .filter((item) => !options.ids || options.ids.includes(item.id))
      .filter((item) => isAttemptAllowed(item))
      .filter((item) => isRetryDue(item, now))
      .filter((item) => !isInQuietHours(item.notification, now))
      .slice(0, normalizeLimit(options.limit)), options.messageBatch, now);
    const allowedItems = applyRateLimit(dueItems, runState, now);
    if (allowedItems.length === 0) return { delivered: 0, deliveryFailures: 0 };

    const sendResults = await sendNotificationItems(this.options.notificationPort, allowedItems);
    const deliveredIds = new Set(sendResults.filter((result) => result.ok).map((result) => result.itemId));
    const failedById = new Map(sendResults.filter((result) => !result.ok).map((result) => [result.itemId, result]));
    runState.outbox = runState.outbox
      .filter((item) => !deliveredIds.has(item.id))
      .map((item) => {
        const failed = failedById.get(item.id);
        if (!failed) return item;
        return {
          ...item,
          status: 'failed',
          attempts: item.attempts + 1,
          updatedAt: now.toISOString(),
          lastError: failed.error ?? 'notification delivery failed',
          delivery: mergeDeliveryState(item, failed),
        };
      });
    const deliveredItems = allowedItems.filter((item) => deliveredIds.has(item.id));
    const failedItems = allowedItems.filter((item) => failedById.has(item.id));
    runState.notificationHistory = [
      ...(runState.notificationHistory ?? []),
      ...deliveredItems.map((item) => ({
        itemId: item.id,
        sentAt: now.toISOString(),
        status: 'sent' as const,
        source: item.event.source,
        title: titleForHistory(item),
        reason: item.reason,
      })),
    ].slice(-MAX_NOTIFICATION_HISTORY);
    runState.failedNotificationHistory = [
      ...(runState.failedNotificationHistory ?? []),
      ...failedItems.map((item) => {
        const failed = failedById.get(item.id);
        return {
          itemId: item.id,
          failedAt: now.toISOString(),
          status: 'failed' as const,
          source: item.event.source,
          title: titleForHistory(item),
          reason: item.reason,
          error: failed?.error ?? 'notification delivery failed',
          attempts: item.attempts + 1,
        };
      }),
    ].slice(-MAX_NOTIFICATION_HISTORY);
    return { delivered: deliveredIds.size, deliveryFailures: failedById.size };
  }

  private async flushAfterRun(
    task: MonitorTask,
    runState: TaskRunState,
  ): Promise<{ delivered: number; deliveryFailures: number }> {
    if (!this.options.autoFlushNotifications) return { delivered: 0, deliveryFailures: 0 };
    if (task.notification.channel !== 'weixin') return { delivered: 0, deliveryFailures: 0 };
    if (isAiReviewEnabled(task)) return { delivered: 0, deliveryFailures: 0 };
    const batch = task.notification.messageBatch;
    return this.flushOutboxForState(runState, batch?.mode && batch.mode !== 'immediate'
      ? { messageBatch: batch }
      : {});
  }

  private async fetchTaskEvents(task: MonitorTask, runState: TaskRunState): Promise<{ events: NormalizedEvent[]; errors: string[] }> {
    const monitors = effectiveMonitors(task);
    const events: NormalizedEvent[] = [];
    const errors: string[] = [];

    for (const monitor of monitors) {
      const sourceType = monitor.type ?? task.source.type;
      const adapter = this.options.adapters[sourceType];
      if (!adapter) throw new Error(`No source adapter registered for ${sourceType}`);
      const monitorId = monitorIdFor(monitor);
      const monitorRun = getMonitorRunState(runState, monitorId);

      // 冷却中：完全不发请求，等平台风控放松。
      if (isMonitorCoolingDown(monitorRun, this.now())) continue;

      try {
        const batch = await adapter.fetch(taskForMonitor(task, monitor, sourceType));
        monitorRun.lastRunAt = this.now().toISOString();
        monitorRun.consecutiveFailures = 0;
        if (batch.length === 0) {
          // 正常的搜索/主页读取不该总是空；连续空结果按限流处理。
          monitorRun.emptyFetches = (monitorRun.emptyFetches ?? 0) + 1;
          const emptyThreshold = emptyFetchCooldownThreshold();
          if (emptyThreshold > 0 && monitorRun.emptyFetches >= emptyThreshold) {
            monitorRun.blockedUntil = new Date(this.now().getTime() + rateLimitCooldownMs()).toISOString();
            monitorRun.lastError = `疑似被限流：连续 ${monitorRun.emptyFetches} 次返回空结果，已冷却至 ${monitorRun.blockedUntil}`;
          } else {
            monitorRun.lastError = undefined;
          }
        } else {
          monitorRun.emptyFetches = 0;
          monitorRun.blockedUntil = undefined;
          monitorRun.lastError = undefined;
        }
        events.push(...batch.map((event) => ({
          ...event,
          metadata: {
            ...(event.metadata ?? {}),
            monitorId,
            monitorLabel: monitor.label,
            monitorTarget: monitor.target,
          },
        })));
      } catch (error) {
        const message = safeErrorMessage(error);
        monitorRun.lastRunAt = this.now().toISOString();
        monitorRun.lastError = message;
        monitorRun.consecutiveFailures = (monitorRun.consecutiveFailures ?? 0) + 1;
        // 明确收到风控/限流信号：立刻冷却，避免继续硬打。
        if (message.includes('RATE_LIMITED')) {
          monitorRun.blockedUntil = new Date(this.now().getTime() + rateLimitCooldownMs()).toISOString();
        }
        errors.push(monitors.length > 1 ? `${monitor.label ?? monitor.target}: ${message}` : message);
      }
    }

    if (errors.length > 0 && (!areAllMonitorsBaselined(runState, monitors) || events.length === 0)) {
      throw new Error(summarizeMonitorErrors(errors));
    }

    return { events, errors };
  }
}

function isMonitorCoolingDown(monitorRun: { blockedUntil?: string }, now: Date): boolean {
  if (!monitorRun.blockedUntil) return false;
  const blockedUntilMs = Date.parse(monitorRun.blockedUntil);
  return Number.isFinite(blockedUntilMs) && blockedUntilMs > now.getTime();
}

/** 被平台限流后的冷却时长，默认 30 分钟。 */
function rateLimitCooldownMs(): number {
  return positiveEnvInt('WATCHTOWER_RATE_LIMIT_COOLDOWN_MS', 30 * 60_000);
}

/** 连续多少次空结果就按限流处理，默认 3 次（设为 0 可关闭这项判定）。 */
function emptyFetchCooldownThreshold(): number {
  return positiveEnvInt('WATCHTOWER_RATE_LIMIT_EMPTY_THRESHOLD', 3);
}

function positiveEnvInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
}

function summarizeMonitorErrors(errors: string[], partial = false): string {
  if (!partial && errors.length === 1) return errors[0] ?? '';
  return `部分监控项读取失败：${errors.slice(0, 3).join('；')}${errors.length > 3 ? `；另有 ${errors.length - 3} 项失败` : ''}`;
}

function normalizeLimit(limit: number | undefined): number | undefined {
  if (limit === undefined) return undefined;
  if (!Number.isInteger(limit) || limit <= 0) throw new Error('flushOutbox limit must be a positive integer');
  return limit;
}

function processFetchedEvents(
  task: MonitorTask,
  runState: TaskRunState,
  events: NormalizedEvent[],
  now: Date,
): { baselineAdded: number; queued: number } {
  const notified = new Set(runState.notifiedEventKeys);
  const monitors = effectiveMonitors(task);
  const monitorIds = new Set(monitors.map((monitor) => monitorIdFor(monitor)));
  const eventsByMonitor = groupEventsByMonitor(task, events);
  let baselineAdded = 0;

  for (const monitor of monitors) {
    const monitorId = monitorIdFor(monitor);
    const monitorRun = getMonitorRunState(runState, monitorId);
    // 冷却中被跳过的监控项本轮没有数据，不能拿空结果当基线，
    // 否则冷却结束后会把该监控项的历史内容全部当成新内容通知一遍。
    if (isMonitorCoolingDown(monitorRun, now)) continue;
    const monitorEvents = eventsByMonitor.get(monitorId) ?? [];
    if (!monitorRun.baselineEstablished) {
      const snapshot = monitorEvents.find(isSnapshotEvent);
      if (snapshot) {
        monitorRun.mode = 'snapshot';
        monitorRun.lastFingerprint = snapshotFingerprint(snapshot);
        monitorRun.seenEventIds = [monitorRun.lastFingerprint];
      } else {
        monitorRun.mode = 'feed';
        const seen = new Set(monitorRun.seenEventIds);
        for (const event of monitorEvents) seen.add(event.eventId);
        monitorRun.seenEventIds = [...seen];
      }
      monitorRun.baselineEstablished = true;
      baselineAdded += monitorEvents.length;
    }
  }

  let queued = 0;
  const newEventsById = new Map<string, NormalizedEvent[]>();
  for (const event of events) {
    const monitorId = monitorIdFromEvent(task, event);
    const monitorRun = getMonitorRunState(runState, monitorId);
    if (isSnapshotEvent(event)) {
      monitorRun.mode = 'snapshot';
      const fingerprint = snapshotFingerprint(event);
      if (monitorRun.lastFingerprint === fingerprint) continue;
      const key = snapshotGroupKey(monitorId, event);
      const group = newEventsById.get(key) ?? [];
      group.push(event);
      newEventsById.set(key, group);
      monitorRun.lastFingerprint = fingerprint;
      monitorRun.seenEventIds = [fingerprint];
      continue;
    }
    monitorRun.mode ??= 'feed';
    const seen = new Set(monitorRun.seenEventIds);
    if (seen.has(event.eventId)) continue;
    const group = newEventsById.get(event.eventId) ?? [];
    group.push(event);
    newEventsById.set(event.eventId, group);
    seen.add(event.eventId);
    monitorRun.seenEventIds = [...seen];
  }

  for (const [eventId, candidates] of newEventsById) {
    const candidate = firstMatchingEvent(task, candidates);
    if (!candidate) continue;
    const { event, match } = candidate;
    if (!match.matched) continue;

    const eventKey = eventKeyFor(task, event, now);
    if (!isSnapshotEvent(event)) {
      if (notified.has(eventKey)) continue;
      notified.add(eventKey);
    }
    runState.outbox.push(createOutboxItem(task, event, match.reason, now, eventKey));
    queued += 1;
  }

  runState.monitorRuns = Object.fromEntries(
    Object.entries(runState.monitorRuns ?? {}).filter(([monitorId]) => monitorIds.has(monitorId)),
  );
  runState.seenEventIds = runState.monitorRuns
    ? aggregateSeenEventIds(runState)
    : runState.seenEventIds.slice(-MAX_SEEN_EVENT_IDS_PER_MONITOR);
  runState.notifiedEventKeys = [...notified];
  runState.baselineEstablished = areAllMonitorsBaselined(runState, monitors);
  return { baselineAdded, queued };
}

function groupEventsByMonitor(task: MonitorTask, events: NormalizedEvent[]): Map<string, NormalizedEvent[]> {
  const groups = new Map<string, NormalizedEvent[]>();
  for (const event of events) {
    const monitorId = monitorIdFromEvent(task, event);
    const group = groups.get(monitorId) ?? [];
    group.push(event);
    groups.set(monitorId, group);
  }
  return groups;
}

function firstMatchingEvent(task: MonitorTask, events: NormalizedEvent[]): { event: NormalizedEvent; match: { matched: boolean; reason: string } } | undefined {
  for (const event of events) {
    const match = matchEvent(task, event);
    if (match.matched) return { event, match };
  }
  return undefined;
}

function matchEvent(task: MonitorTask, event: NormalizedEvent): { matched: boolean; reason: string } {
  if (task.ai.strategy === 'ai_on_new_item') return { matched: true, reason: 'ai_on_new_item' };
  const monitor = monitorFromEvent(task, event);
  const filters = monitor?.filters ?? task.filters;
  const scan = monitor?.scan ?? task.scan;
  const keywords = filters.keywords ?? [];
  if (keywords.length === 0) return { matched: true, reason: 'new_item' };

  const text = eventSearchText(event, scan.comments === true);
  const haystack = filters.caseSensitive ? text : text.toLocaleLowerCase();
  for (const keyword of keywords) {
    const needle = filters.caseSensitive ? keyword : keyword.toLocaleLowerCase();
    if (needle && haystack.includes(needle)) return { matched: true, reason: `keyword:${keyword}` };
  }
  return { matched: false, reason: 'no_match' };
}

function eventSearchText(event: NormalizedEvent, includeComments: boolean): string {
  const fields = [event.title, event.body, event.author, event.url];
  if (includeComments) fields.push(...(event.comments ?? []).map((comment) => comment.body));
  return fields.filter(Boolean).join('\n');
}

function createOutboxItem(task: MonitorTask, event: NormalizedEvent, reason: string, now: Date, id?: string): OutboxItem {
  const timestamp = now.toISOString();
  const status = isAiReviewEnabled(task) ? 'review_pending' : 'pending';
  return {
    id: id ?? `${task.id}:${event.eventId}`,
    taskId: task.id,
    eventId: event.eventId,
    event,
    reason,
    status,
    attempts: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
    notification: task.notification,
    review: status === 'review_pending' ? { attempts: 0 } : undefined,
  };
}

function effectiveMonitors(task: MonitorTask): MonitorSource[] {
  return task.monitors?.length
    ? task.monitors
    : [{ id: 'default', type: task.source.type, target: task.source.target, filters: task.filters, scan: task.scan }];
}

function taskForMonitor(task: MonitorTask, monitor: MonitorSource, sourceType: string): MonitorTask {
  return {
    ...task,
    source: { type: sourceType, target: monitor.target },
    filters: {
      ...task.filters,
      ...(monitor.filters ?? {}),
      keywords: monitor.filters?.keywords ?? task.filters.keywords,
    },
    scan: { ...task.scan, ...(monitor.scan ?? {}) },
  };
}

function monitorFromEvent(task: MonitorTask, event: NormalizedEvent): MonitorSource | undefined {
  const monitorId = typeof event.metadata?.monitorId === 'string' ? event.metadata.monitorId : undefined;
  if (!monitorId) return undefined;
  return effectiveMonitors(task).find((monitor) => monitorIdFor(monitor) === monitorId);
}

function monitorIdFromEvent(task: MonitorTask, event: NormalizedEvent): string {
  const monitorId = typeof event.metadata?.monitorId === 'string' ? event.metadata.monitorId : undefined;
  return monitorId ?? monitorIdFor(effectiveMonitors(task)[0] ?? { target: task.source.target, type: task.source.type });
}

function monitorIdFor(monitor: MonitorSource): string {
  return monitor.id ?? `${monitor.type ?? ''}:${monitor.target}`;
}

function getTaskRunState(state: MonitorState, taskId: string): TaskRunState {
  state.taskRuns[taskId] ??= {
    taskId,
    baselineEstablished: false,
    seenEventIds: [],
    notifiedEventKeys: [],
    outbox: [],
    consecutiveFailures: 0,
  };
  return state.taskRuns[taskId];
}

function getMonitorRunState(runState: TaskRunState, monitorId: string): MonitorRunState {
  runState.monitorRuns ??= {};
  runState.monitorRuns[monitorId] ??= {
    monitorId,
    baselineEstablished: false,
    seenEventIds: [],
  };
  return runState.monitorRuns[monitorId];
}

function migrateLegacyMonitorRuns(task: MonitorTask, runState: TaskRunState): void {
  if (runState.monitorRuns !== undefined || !runState.baselineEstablished) return;
  runState.monitorRuns = Object.fromEntries(effectiveMonitors(task).map((monitor) => {
    const monitorId = monitorIdFor(monitor);
    return [monitorId, {
      monitorId,
      baselineEstablished: true,
      seenEventIds: [...runState.seenEventIds],
      mode: 'feed',
      lastRunAt: runState.lastRunAt,
      lastError: runState.lastError,
      consecutiveFailures: runState.consecutiveFailures,
    }];
  }));
}

function areAllMonitorsBaselined(runState: TaskRunState, monitors: MonitorSource[]): boolean {
  return monitors.every((monitor) => getMonitorRunState(runState, monitorIdFor(monitor)).baselineEstablished);
}

function aggregateSeenEventIds(runState: TaskRunState): string[] {
  const seen = new Set<string>();
  for (const monitorRun of Object.values(runState.monitorRuns ?? {})) {
    for (const eventId of monitorRun.seenEventIds) seen.add(eventId);
  }
  return [...seen];
}

function isSnapshotEvent(event: NormalizedEvent): boolean {
  return event.source === 'web'
    || typeof event.metadata?.contentHash === 'string'
    || event.metadata?.mode === 'public_page_change';
}

function snapshotFingerprint(event: NormalizedEvent): string {
  const contentHash = typeof event.metadata?.contentHash === 'string' ? event.metadata.contentHash : undefined;
  return contentHash || event.eventId;
}

function snapshotGroupKey(monitorId: string, event: NormalizedEvent): string {
  return `${monitorId}:snapshot:${event.eventId}`;
}

function eventKeyFor(task: MonitorTask, event: NormalizedEvent, now: Date): string {
  if (!isSnapshotEvent(event)) return `${task.id}:${event.eventId}`;
  const monitorId = monitorIdFromEvent(task, event);
  return `${task.id}:${monitorId}:snapshot:${event.eventId}:${now.toISOString()}`;
}

function recordRunHistory(runState: TaskRunState, entry: RunHistoryEntry): void {
  runState.runHistory = [...(runState.runHistory ?? []), entry].slice(-MAX_RUN_HISTORY);
}

function compactTaskStates(state: MonitorState): void {
  for (const runState of Object.values(state.taskRuns)) compactTaskRunState(runState);
}

function compactTaskRunState(runState: TaskRunState): void {
  for (const monitorRun of Object.values(runState.monitorRuns ?? {})) {
    if (monitorRun.mode === 'snapshot') {
      const fingerprint = monitorRun.lastFingerprint ?? monitorRun.seenEventIds.at(-1);
      monitorRun.seenEventIds = fingerprint ? [fingerprint] : [];
    } else {
      monitorRun.seenEventIds = monitorRun.seenEventIds.slice(-MAX_SEEN_EVENT_IDS_PER_MONITOR);
    }
  }
  runState.seenEventIds = aggregateSeenEventIds(runState);
  runState.notifiedEventKeys = runState.notifiedEventKeys.slice(-MAX_NOTIFIED_EVENT_KEYS);
  runState.notificationHistory = (runState.notificationHistory ?? []).slice(-MAX_NOTIFICATION_HISTORY);
  runState.failedNotificationHistory = (runState.failedNotificationHistory ?? []).slice(-MAX_NOTIFICATION_HISTORY);
  runState.reviewHistory = (runState.reviewHistory ?? []).slice(-MAX_REVIEW_HISTORY);
  runState.outbox = compactOutbox(runState.outbox);
}

function compactOutbox(outbox: OutboxItem[]): OutboxItem[] {
  const retainedRejected = outbox.filter((item) => item.status === 'review_rejected').slice(-MAX_RETAINED_REJECTED_OUTBOX);
  const retainedExhaustedFailed = outbox
    .filter((item) => item.status === 'failed' && !isAttemptAllowed(item))
    .slice(-MAX_RETAINED_EXHAUSTED_FAILED_OUTBOX);
  const retainedTerminalIds = new Set([...retainedRejected, ...retainedExhaustedFailed].map((item) => item.id));
  return outbox.filter((item) => {
    if (item.status === 'review_rejected') return retainedTerminalIds.has(item.id);
    if (item.status === 'failed' && !isAttemptAllowed(item)) return retainedTerminalIds.has(item.id);
    return true;
  });
}

function withRunTiming<T extends RunResult>(result: T, startedAt: string, finishedAt: string): T & { startedAt: string; finishedAt: string } {
  return { ...result, startedAt, finishedAt };
}

function emptyResult(taskId: string, status: RunResult['status']): RunResult {
  return {
    taskId,
    status,
    fetched: 0,
    baselineAdded: 0,
    queued: 0,
    delivered: 0,
    deliveryFailures: 0,
  };
}

function safeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500);
}

async function sendNotificationItems(port: NotificationPort, items: OutboxItem[]): Promise<NotificationItemSendResult[]> {
  if (port.sendWithResults) {
    try {
      const report = await port.sendWithResults(items);
      const resultsById = new Map(report.items.map((result) => [result.itemId, result]));
      return items.map((item) => resultsById.get(item.id) ?? {
        itemId: item.id,
        ok: false,
        error: 'notification port returned no result for item',
      });
    } catch (error) {
      return items.map((item) => ({ itemId: item.id, ok: false, error: safeErrorMessage(error) }));
    }
  }

  const results: NotificationItemSendResult[] = [];
  for (const item of items) {
    try {
      await port.send([item]);
      results.push({ itemId: item.id, ok: true });
    } catch (error) {
      results.push({ itemId: item.id, ok: false, error: safeErrorMessage(error) });
    }
  }
  return results;
}

function mergeDeliveryState(item: OutboxItem, result: NotificationItemSendResult): OutboxItem['delivery'] | undefined {
  const sentIndexes = new Set(item.delivery?.sentMessageIndexes ?? []);
  for (const index of result.sentMessageIndexes ?? []) sentIndexes.add(index);
  return sentIndexes.size > 0 ? { sentMessageIndexes: [...sentIndexes].sort((left, right) => left - right) } : item.delivery;
}

function titleForHistory(item: OutboxItem): string {
  return (item.event.title || item.event.body || item.eventId).slice(0, 200);
}

function isAiReviewEnabled(task: MonitorTask): boolean {
  return task.ai.review?.enabled === true || task.ai.strategy === 'ai_on_suspect' || task.ai.strategy === 'ai_on_new_item';
}

function isRetryDue(item: OutboxItem, now: Date): boolean {
  if (item.status !== 'failed') return true;
  const retryDelayMs = item.notification?.retryDelayMs;
  if (!retryDelayMs) return true;
  const lastTriedAt = Date.parse(item.updatedAt);
  if (Number.isNaN(lastTriedAt)) return true;
  return now.getTime() - lastTriedAt >= retryDelayMs;
}

function isAttemptAllowed(item: OutboxItem): boolean {
  const maxAttempts = item.notification?.maxAttempts;
  return maxAttempts === undefined || maxAttempts <= 0 || item.attempts < maxAttempts;
}

function emptyReviewResult(checkedAt: string, taskIds: string[], deferred = 0): AiReviewRunResult {
  return {
    checkedAt,
    reviewed: 0,
    deferred,
    approved: 0,
    rejected: 0,
    failures: 0,
    delivered: 0,
    deliveryFailures: 0,
    taskIds,
  };
}

function reviewItemLimitForTask(task: MonitorTask, runState: TaskRunState | undefined, reviewDate: string, reviewMonth: string): number | undefined {
  const perRun = task.ai.review?.maxItemsPerRun;
  const perDay = task.ai.review?.maxItemsPerDay;
  const perMonth = task.ai.review?.maxItemsPerMonth;
  const limits: number[] = [];
  if (perRun !== undefined) limits.push(perRun);

  if (perDay !== undefined) {
    const usedToday = runState?.reviewUsage?.date === reviewDate ? runState.reviewUsage.reviewed : 0;
    limits.push(Math.max(0, perDay - usedToday));
  }

  if (perMonth !== undefined) {
    const usedThisMonth = runState?.reviewUsage?.month === reviewMonth ? runState.reviewUsage.reviewedThisMonth ?? 0 : 0;
    limits.push(Math.max(0, perMonth - usedThisMonth));
  }

  return limits.length ? Math.min(...limits) : undefined;
}

function recordReviewUsage(items: Array<{ task: MonitorTask; item: OutboxItem }>, state: MonitorState, reviewDate: string, reviewMonth: string): void {
  const countsByTask = new Map<string, number>();
  for (const { task } of items) countsByTask.set(task.id, (countsByTask.get(task.id) ?? 0) + 1);
  for (const [taskId, count] of countsByTask) {
    const runState = getTaskRunState(state, taskId);
    const currentDay = runState.reviewUsage?.date === reviewDate ? runState.reviewUsage.reviewed : 0;
    const currentMonth = runState.reviewUsage?.month === reviewMonth ? runState.reviewUsage.reviewedThisMonth ?? 0 : 0;
    runState.reviewUsage = {
      date: reviewDate,
      reviewed: currentDay + count,
      month: reviewMonth,
      reviewedThisMonth: currentMonth + count,
    };
  }
}

function updateReviewedItem(
  state: MonitorState,
  taskId: string,
  itemId: string,
  update: {
    status: OutboxItem['status'];
    reason: string;
    reviewer: string;
    decision?: 'approved' | 'rejected';
    promptVersion?: string;
  },
  now: Date,
): void {
  const runState = getTaskRunState(state, taskId);
  const reviewedAt = now.toISOString();
  const current = runState.outbox.find((item) => item.id === itemId);
  runState.outbox = runState.outbox.map((item) => {
    if (item.id !== itemId) return item;
    return {
      ...item,
      status: update.status,
      updatedAt: reviewedAt,
      review: {
        attempts: (item.review?.attempts ?? 0) + 1,
        reviewedAt,
        decision: update.decision,
        reason: update.reason,
        reviewer: update.reviewer,
        ...(update.promptVersion ? { promptVersion: update.promptVersion } : {}),
      },
    };
  });
  if (current) {
    runState.reviewHistory = [
      ...(runState.reviewHistory ?? []),
      {
        itemId,
        reviewedAt,
        status: update.status,
        ...(update.decision ? { decision: update.decision } : {}),
        reviewer: update.reviewer,
        reason: update.reason,
        ...(update.promptVersion ? { promptVersion: update.promptVersion } : {}),
        source: current.event.source,
        title: titleForHistory(current),
      },
    ].slice(-MAX_REVIEW_HISTORY);
  }
}

function markReviewFailures(
  items: Array<{ task: MonitorTask; item: OutboxItem }>,
  state: MonitorState,
  reason: string,
  now: Date,
): void {
  for (const { task, item } of items) {
    updateReviewedItem(state, task.id, item.id, {
      status: task.ai.review?.onError === 'send_by_rules' ? 'pending' : 'review_failed',
      reason,
      reviewer: 'ai-reviewer',
      promptVersion: aiReviewPromptVersion(task),
    }, now);
  }
}

function aiReviewPromptVersion(task: MonitorTask): string | undefined {
  const instructions = task.ai.review?.instructions?.trim();
  if (!instructions) return undefined;
  const payload = JSON.stringify({
    strategy: task.ai.strategy,
    mode: task.ai.review?.mode ?? 'balanced',
    instructions,
  });
  return `sha256:${createHash('sha256').update(payload).digest('hex').slice(0, 12)}`;
}

function isInQuietHours(notification: OutboxItem['notification'], now: Date): boolean {
  const quietHours = notification?.quietHours;
  if (quietHours?.enabled !== true) return false;
  const start = parseClockMinutes(quietHours.start);
  const end = parseClockMinutes(quietHours.end);
  if (start === undefined || end === undefined || start === end) return false;
  const current = now.getHours() * 60 + now.getMinutes();
  return start < end
    ? current >= start && current < end
    : current >= start || current < end;
}

function applyRateLimit(items: OutboxItem[], runState: TaskRunState, now: Date): OutboxItem[] {
  const recentSent = (runState.notificationHistory ?? [])
    .filter((entry) => {
      const sentAt = Date.parse(entry.sentAt);
      return !Number.isNaN(sentAt) && now.getTime() - sentAt < 60 * 60 * 1000;
    })
    .length;
  let projectedSent = recentSent;
  const allowed: OutboxItem[] = [];

  for (const item of items) {
    const maxPerHour = item.notification?.rateLimit?.maxPerHour;
    if (maxPerHour !== undefined && projectedSent >= maxPerHour) continue;
    allowed.push(item);
    if (maxPerHour !== undefined) projectedSent += 1;
  }
  return allowed;
}

function applyMessageBatch(
  items: OutboxItem[],
  batch: NotificationConfig['messageBatch'] | undefined,
  now: Date,
): OutboxItem[] {
  if (!batch || batch.mode === 'immediate') return items;
  if (batch.mode === 'count') {
    const count = batch.count ?? 1;
    return items.length >= count ? items.slice(0, count) : [];
  }
  if (batch.mode === 'time_window') {
    const windowMs = batch.windowMs ?? 0;
    const firstCreatedAt = Date.parse(items[0]?.createdAt ?? '');
    if (Number.isNaN(firstCreatedAt)) return [];
    return now.getTime() - firstCreatedAt >= windowMs ? items : [];
  }
  return items;
}

function parseClockMinutes(value: string): number | undefined {
  const match = value.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!match) return undefined;
  return Number(match[1]) * 60 + Number(match[2]);
}
