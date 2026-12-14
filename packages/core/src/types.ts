export type AiInterventionStrategy = 'rules_only' | 'ai_on_suspect' | 'ai_on_new_item';
export type TaskProfile = 'test' | 'production';

export type OutboxStatus = 'pending' | 'failed' | 'review_pending' | 'review_rejected' | 'review_failed';

export interface AiReviewConfig {
  enabled?: boolean;
  instructions?: string;
  intervalMs?: number;
  maxItemsPerRun?: number;
  maxItemsPerDay?: number;
  maxItemsPerMonth?: number;
  mode?: 'strict' | 'balanced' | 'loose';
  onError?: 'hold' | 'send_by_rules';
}

export interface AiReviewTask {
  id: string;
  name: string;
  enabled: boolean;
  taskIds: string[];
  provider: 'openclaw_default' | 'custom_api';
  modelConfigId?: string;
  model?: string;
  apiBaseUrl?: string;
  apiKeyEnv?: string;
  mode?: AiReviewConfig['mode'];
  instructions?: string;
  intervalMs?: number;
  maxItemsPerRun?: number;
  maxItemsPerDay?: number;
  maxItemsPerMonth?: number;
  onError?: AiReviewConfig['onError'];
  createdAt: string;
  updatedAt: string;
}

export interface AiReviewTaskFile {
  reviewTasks: AiReviewTask[];
}

export interface AiModelConfig {
  id: string;
  name: string;
  provider: 'openai_compatible' | 'openai' | 'deepseek' | 'ollama' | 'lm_studio' | 'moonshot' | 'zai' | 'volcengine' | 'cerebras' | 'custom';
  baseUrl?: string;
  apiKeyEnv?: string;
  models: string[];
  createdAt: string;
  updatedAt: string;
}

export interface AiModelConfigFile {
  modelConfigs: AiModelConfig[];
}

export interface MonitorTask {
  id: string;
  name: string;
  enabled: boolean;
  profile?: TaskProfile;
  monitors?: MonitorSource[];
  source: {
    type: string;
    target: string;
  };
  schedule: {
    intervalMs: number;
  };
  filters: {
    keywords: string[];
    caseSensitive?: boolean;
  };
  scan: {
    body: boolean;
    comments: boolean;
    images: boolean;
    ocr: boolean;
  };
  ai: {
    strategy: AiInterventionStrategy;
    review?: AiReviewConfig;
  };
  notification: NotificationConfig;
  createdAt: string;
  updatedAt: string;
}

export interface MonitorSource {
  id?: string;
  type?: string;
  target: string;
  label?: string;
  filters?: {
    keywords?: string[];
    caseSensitive?: boolean;
  };
  scan?: {
    body?: boolean;
    comments?: boolean;
    images?: boolean;
    ocr?: boolean;
  };
}

export interface NotificationConfig {
  channel: string;
  target?: string;
  template?: string;
  deliveryMode?: 'single' | 'split_blocks';
  messageBatch?: {
    mode: 'immediate' | 'count' | 'time_window';
    count?: number;
    windowMs?: number;
  };
  quietHours?: {
    enabled?: boolean;
    start: string;
    end: string;
  };
  rateLimit?: {
    maxPerHour?: number;
  };
  retryDelayMs?: number;
  maxAttempts?: number;
}

export interface NormalizedComment {
  author?: string;
  body: string;
  publishedAt?: string;
}

export interface NormalizedEvent {
  eventId: string;
  source: string;
  sourceItemId: string;
  author?: string;
  title?: string;
  body?: string;
  comments?: NormalizedComment[];
  imageUrls?: string[];
  url?: string;
  publishedAt?: string;
  capturedAt: string;
  metadata?: Record<string, unknown>;
}

export interface OutboxItem {
  id: string;
  taskId: string;
  eventId: string;
  event: NormalizedEvent;
  reason: string;
  status: OutboxStatus;
  attempts: number;
  createdAt: string;
  updatedAt: string;
  lastError?: string;
  notification?: NotificationConfig;
  delivery?: {
    sentMessageIndexes?: number[];
  };
  review?: {
    attempts: number;
    reviewedAt?: string;
    decision?: 'approved' | 'rejected';
    reason?: string;
    reviewer?: string;
    promptVersion?: string;
  };
}

export interface TaskRunState {
  taskId: string;
  baselineEstablished: boolean;
  seenEventIds: string[];
  notifiedEventKeys: string[];
  monitorRuns?: Record<string, MonitorRunState>;
  outbox: OutboxItem[];
  runHistory?: RunHistoryEntry[];
  notificationHistory?: NotificationHistoryEntry[];
  failedNotificationHistory?: FailedNotificationHistoryEntry[];
  reviewHistory?: AiReviewHistoryEntry[];
  reviewUsage?: {
    date: string;
    reviewed: number;
    month?: string;
    reviewedThisMonth?: number;
  };
  lastRunAt?: string;
  lastError?: string;
  consecutiveFailures: number;
}

export interface MonitorRunState {
  monitorId: string;
  baselineEstablished: boolean;
  seenEventIds: string[];
  mode?: 'feed' | 'snapshot';
  lastFingerprint?: string;
  lastRunAt?: string;
  lastError?: string;
  consecutiveFailures?: number;
  /** 被平台限流后的冷却截止时间；在此之前跳过该监控项，不再发请求。 */
  blockedUntil?: string;
  /** 连续返回空结果的次数，用于判定是否已被限流。 */
  emptyFetches?: number;
}

export interface RunHistoryEntry extends RunResult {
  startedAt: string;
  finishedAt: string;
}

export interface NotificationHistoryEntry {
  itemId: string;
  sentAt: string;
  status?: 'sent';
  source?: string;
  title?: string;
  reason?: string;
}

export interface FailedNotificationHistoryEntry {
  itemId: string;
  failedAt: string;
  status: 'failed';
  source?: string;
  title?: string;
  reason?: string;
  error?: string;
  attempts?: number;
}

export type NotificationDeliveryHistoryEntry = NotificationHistoryEntry | FailedNotificationHistoryEntry;

export interface AiReviewHistoryEntry {
  itemId: string;
  reviewedAt: string;
  status: OutboxStatus;
  decision?: 'approved' | 'rejected';
  reviewer?: string;
  reason?: string;
  promptVersion?: string;
  source?: string;
  title?: string;
}

export interface MonitorState {
  taskRuns: Record<string, TaskRunState>;
}

export interface TaskFile {
  tasks: MonitorTask[];
}

export interface RunResult {
  taskId: string;
  status: 'ok' | 'skipped' | 'error';
  fetched: number;
  baselineAdded: number;
  queued: number;
  delivered: number;
  deliveryFailures: number;
  error?: string;
}

export interface AiReviewItem {
  task: MonitorTask;
  item: OutboxItem;
}

export interface AiReviewDecision {
  itemId: string;
  approved: boolean;
  reason: string;
}

export interface AiReviewer {
  review(items: AiReviewItem[]): Promise<AiReviewDecision[]>;
}

export interface SourceAdapter {
  fetch(task: MonitorTask): Promise<NormalizedEvent[]>;
}

export interface NotificationPort {
  send(items: OutboxItem[]): Promise<void>;
  sendWithResults?(items: OutboxItem[]): Promise<NotificationSendReport>;
}

export interface NotificationSendReport {
  items: NotificationItemSendResult[];
}

export interface NotificationItemSendResult {
  itemId: string;
  ok: boolean;
  error?: string;
  sentMessageIndexes?: number[];
}

export interface Store<T> {
  load(): Promise<T>;
  save(value: T): Promise<void>;
  close?(): void;
}
