import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import {
  MonitorEngine,
  type AiModelConfig,
  type AiModelConfigFile,
  type AiReviewTask,
  type AiReviewTaskFile,
  type AiReviewer,
  type AiReviewRunResult,
  type AiReviewHistoryEntry,
  type AiReviewConfig,
  type AiInterventionStrategy,
  type TaskProfile,
  type MonitorState,
  type MonitorSource,
  type MonitorTask,
  type NotificationConfig,
  type NotificationDeliveryHistoryEntry,
  type NotificationPort,
  type OutboxItem,
  type RunHistoryEntry,
  type RunResult,
  type SourceAdapter,
  type Store,
  type TaskFile,
} from '@watchtower-mcp/core';
import {
  OpenClawWeixinNotificationPort,
  previewOutbox,
  type DryRunSend,
  type OutboxPreview,
} from '@watchtower-mcp/notifications';
import { createDefaultAdapters, normalizeSourceType, supportedSourceTypes } from './adapter-registry.js';
import { backupData, restoreData, type BackupResult, type RestoreResult } from './backup.js';
import { createReviewerForAiReviewTask } from './model-api-ai-reviewer.js';
import { createWatchtowerStores } from './storage.js';
import {
  KnowledgeStore,
  type CreateAnchorInput,
  type CreateNoteInput,
  type MediaNote,
  type NoteAnchor,
  type NoteFilter,
  type NoteWithAnchors,
  type UpdateAnchorInput,
  type UpdateNoteInput,
} from './knowledge/index.js';

type NotificationBatchMode = NonNullable<NotificationConfig['messageBatch']>['mode'];
const MODEL_FETCH_TIMEOUT_MS = 8_000;
const MODEL_TEST_TIMEOUT_MS = 12_000;
const PERSONA_ORGANIZE_TIMEOUT_MS = 60_000;
const PERSONA_ORGANIZE_MAX_TOKENS = 6_000;
const PERSONA_TRANSLATE_TIMEOUT_MS = 60_000;
const PERSONA_TRANSLATE_CHUNK_CHARS = 1_800;
const PERSONA_TRANSLATE_MAX_TOKENS = 8_000;
const PERSONA_TRANSLATE_MAX_RETRIES = 1;
type PersonaTranslateTarget = 'all' | 'soul' | 'agents' | 'user';
type PersonaTranslateOptions = {
  chunkChars: number;
  timeoutMs: number;
  maxTokens: number;
  retryOnLength: boolean;
};

class AiOutputLengthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiOutputLengthError';
  }
}

export interface WatchtowerControllerOptions {
  dataDir: string;
  backupRoot?: string;
  adapters?: Record<string, SourceAdapter>;
  notificationPort?: NotificationPort;
  now?: () => Date;
  runRegistry?: Set<string>;
  allowRealNotifications?: boolean;
  notificationEnv?: NodeJS.ProcessEnv;
  autoFlushNotifications?: boolean;
  aiReviewer?: AiReviewer;
  knowledgeStore?: KnowledgeStore;
}

export interface CreateTaskInput {
  name?: string;
  sourceType: string;
  target?: string;
  monitors?: MonitorSource[];
  profile?: TaskProfile;
  keywords?: string[];
  intervalMs?: number;
  aiStrategy?: AiInterventionStrategy;
  aiReviewEnabled?: boolean;
  aiReviewInstructions?: string;
  aiReviewIntervalMs?: number;
  aiReviewMaxItemsPerRun?: number;
  aiReviewMaxItemsPerDay?: number;
  aiReviewMaxItemsPerMonth?: number;
  aiReviewMode?: AiReviewConfig['mode'];
  aiReviewOnError?: AiReviewConfig['onError'];
  enabled?: boolean;
  notificationChannel?: string;
  notificationTarget?: string;
  notificationTemplate?: string;
  notificationDeliveryMode?: NotificationConfig['deliveryMode'];
  notificationBatchMode?: NotificationBatchMode;
  notificationBatchCount?: number;
  notificationBatchWindowMs?: number;
  quietHoursEnabled?: boolean;
  quietHoursStart?: string;
  quietHoursEnd?: string;
  maxNotificationsPerHour?: number;
  notificationRetryDelayMs?: number;
  notificationMaxAttempts?: number;
}

export interface UpdateTaskInput {
  taskId: string;
  name?: string;
  enabled?: boolean;
  profile?: TaskProfile;
  keywords?: string[];
  intervalMs?: number;
  monitors?: MonitorSource[];
  aiStrategy?: AiInterventionStrategy;
  aiReviewEnabled?: boolean;
  aiReviewInstructions?: string;
  aiReviewIntervalMs?: number;
  aiReviewMaxItemsPerRun?: number;
  aiReviewMaxItemsPerDay?: number;
  aiReviewMaxItemsPerMonth?: number;
  aiReviewMode?: AiReviewConfig['mode'];
  aiReviewOnError?: AiReviewConfig['onError'];
  notificationChannel?: string;
  notificationTarget?: string;
  notificationTemplate?: string;
  notificationDeliveryMode?: NotificationConfig['deliveryMode'];
  notificationBatchMode?: NotificationBatchMode;
  notificationBatchCount?: number;
  notificationBatchWindowMs?: number;
  quietHoursEnabled?: boolean;
  quietHoursStart?: string;
  quietHoursEnd?: string;
  maxNotificationsPerHour?: number;
  notificationRetryDelayMs?: number;
  notificationMaxAttempts?: number;
}

export interface ClearTaskOutboxInput {
  taskId: string;
  confirmClear: boolean;
}

export interface DeleteTaskInput {
  taskId: string;
  confirmDelete: boolean;
}

export interface UpsertAiReviewTaskInput {
  id?: string;
  name?: string;
  enabled?: boolean;
  taskIds?: string[];
  provider?: AiReviewTask['provider'];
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
}

export interface RestoreDataInput {
  backupDir: string;
  confirmRestore: boolean;
}

export interface UpsertAiModelConfigInput {
  id?: string;
  name?: string;
  provider?: AiModelConfig['provider'];
  baseUrl?: string;
  apiKeyEnv?: string;
  models?: string[];
}

export interface FetchAiModelsInput {
  provider?: AiModelConfig['provider'];
  baseUrl?: string;
  apiKeyEnv?: string;
  apiKey?: string;
}

export interface FetchAiModelsResult {
  provider: AiModelConfig['provider'];
  baseUrl: string;
  requestUrl: string;
  models: string[];
  count: number;
  durationMs: number;
}

export interface TestAiModelInput {
  provider?: AiModelConfig['provider'];
  baseUrl?: string;
  apiKeyEnv?: string;
  apiKey?: string;
  model?: string;
}

export interface TestAiModelResult {
  provider: AiModelConfig['provider'];
  baseUrl: string;
  requestUrl: string;
  model: string;
  ok: true;
  durationMs: number;
  sampleText?: string;
}

export interface DeleteAiModelConfigInput {
  id: string;
  confirmDelete: boolean;
}

export interface DeleteAiReviewTaskInput {
  id: string;
  confirmDelete: boolean;
}

export interface OrganizePersonaInput {
  modelConfigId?: string;
  model?: string;
  apiKey?: string;
  cardJson?: string;
  soul?: string;
  agents?: string;
  user?: string;
}

export interface OrganizePersonaResult {
  modelConfigId: string;
  model: string;
  files: {
    soul: string;
    agents: string;
    user: string;
  };
  durationMs: number;
}

export interface TranslatePersonaInput {
  modelConfigId?: string;
  model?: string;
  apiKey?: string;
  targetLanguage?: string;
  targetFile?: string;
  soul?: string;
  agents?: string;
  user?: string;
  chunkChars?: number;
  timeoutSeconds?: number;
  maxTokens?: number;
  retryOnLength?: boolean;
}

export interface TranslatePersonaResult {
  modelConfigId: string;
  model: string;
  targetLanguage: string;
  targetFile: PersonaTranslateTarget;
  files: {
    soul: string;
    agents: string;
    user: string;
  };
  durationMs: number;
}

export interface GetPendingNotificationsInput {
  limit?: number;
  taskId?: string;
  status?: string;
}

export interface PendingNotificationItem {
  taskId: string;
  taskName: string;
  itemId: string;
  status: string;
  reason: string;
  channel: string;
  createdAt: string;
  event: {
    source: string;
    title?: string;
    author?: string;
    url?: string;
    body?: string;
    publishedAt?: string;
  };
  previewText: string;
}

export interface DispatchNotificationInput {
  taskId: string;
  itemId: string;
  handledByAgent?: boolean;
  channel?: string;
}

export interface SendInstantMessageInput {
  title: string;
  body: string;
  channel?: string;
  url?: string;
}

export class WatchtowerController {
  private readonly taskStore: Store<TaskFile>;
  private readonly aiReviewTaskStore: Store<AiReviewTaskFile>;
  private readonly aiModelConfigStore: Store<AiModelConfigFile>;
  private readonly stateStore: Store<MonitorState>;
  private readonly engine: MonitorEngine;
  private readonly now: () => Date;
  private readonly allowRealNotifications: boolean;
  private readonly notificationEnv: NodeJS.ProcessEnv;
  private readonly configuredNotificationPort?: NotificationPort;
  private readonly aiReviewer?: AiReviewer;
  private readonly dataDir: string;
  private readonly backupRoot?: string;
  private _knowledgeStore?: KnowledgeStore;
  private readonly explicitKnowledgeStore?: KnowledgeStore;

  get knowledgeStore(): KnowledgeStore {
    if (!this._knowledgeStore) {
      this._knowledgeStore = this.explicitKnowledgeStore ?? new KnowledgeStore(resolve(this.dataDir, 'knowledge.sqlite'));
    }
    return this._knowledgeStore;
  }

  constructor(options: WatchtowerControllerOptions) {
    this.dataDir = options.dataDir;
    this.backupRoot = options.backupRoot;
    this.now = options.now ?? (() => new Date());
    this.allowRealNotifications = options.allowRealNotifications ?? false;
    this.notificationEnv = options.notificationEnv ?? process.env;
    this.configuredNotificationPort = options.notificationPort;
    this.aiReviewer = options.aiReviewer;
    this.explicitKnowledgeStore = options.knowledgeStore;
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

  supportedSources(): string[] {
    return supportedSourceTypes();
  }

  close(): void {
    this.taskStore.close?.();
    this.aiReviewTaskStore.close?.();
    this.aiModelConfigStore.close?.();
    this.stateStore.close?.();
    this._knowledgeStore?.close();
    this._knowledgeStore = undefined;
  }

  listNotes(filter?: NoteFilter): MediaNote[] {
    return this.knowledgeStore.listNotes(filter);
  }

  getNote(id: string): NoteWithAnchors | null {
    return this.knowledgeStore.getNote(id);
  }

  createNote(input: CreateNoteInput): MediaNote {
    return this.knowledgeStore.createNote(input);
  }

  updateNote(id: string, patch: UpdateNoteInput): MediaNote | null {
    return this.knowledgeStore.updateNote(id, patch);
  }

  deleteNote(id: string): boolean {
    return this.knowledgeStore.deleteNote(id);
  }

  addNoteAnchor(noteId: string, input: CreateAnchorInput): NoteAnchor {
    return this.knowledgeStore.addAnchor(noteId, input);
  }

  updateNoteAnchor(anchorId: string, patch: UpdateAnchorInput): NoteAnchor | null {
    return this.knowledgeStore.updateAnchor(anchorId, patch);
  }

  deleteNoteAnchor(anchorId: string): boolean {
    return this.knowledgeStore.deleteAnchor(anchorId);
  }

  exportNoteMarkdown(noteId: string): string {
    return this.knowledgeStore.exportMarkdown(noteId);
  }

  async assistNoteWithAi(noteId: string, input: { action?: string; prompt?: string; content?: string } = {}): Promise<MediaNote> {
    const existing = this.knowledgeStore.getNote(noteId);
    if (!existing) throw new Error(`Note not found: ${noteId}`);

    const modelConfigs = (await this.aiModelConfigStore.load()).modelConfigs;
    const activeModel = modelConfigs.find((c) => c.models && c.models.length > 0) || modelConfigs[0];

    const contextText = [
      `标题: ${existing.note.title}`,
      existing.note.author ? `作者: ${existing.note.author}` : '',
      existing.note.summary ? `简介: ${existing.note.summary}` : '',
      input.content ? `正文/字幕/内容:\n${input.content}` : '',
      input.prompt ? `补充指令: ${input.prompt}` : '',
    ].filter(Boolean).join('\n');

    let aiSummaryData: any = null;

    if (activeModel && activeModel.models?.[0]) {
      const modelName = activeModel.models[0];
      const apiKey = activeModel.apiKeyEnv ? this.notificationEnv[activeModel.apiKeyEnv] : undefined;
      const systemPrompt = '你是一个专业的音视频与长文精读速览助手。请严格输出结构化 JSON，不要包含任何 markdown 代码块标识（如 ```json）或前后闲聊。JSON 字段包括 outline: Array<{ timeSeconds?: number; title: string; summary: string }> 和 keyTakeaways: string[]。';
      const userPrompt = `请对以下内容进行深度精读提炼：\n\n${contextText}`;

      try {
        let rawText = '';
        if (activeModel.provider === 'ollama') {
          rawText = await chatOllamaText(activeModel.baseUrl || 'http://127.0.0.1:11434', modelName, userPrompt, 30_000, 'AI 伴读总结', systemPrompt, 2000);
        } else {
          rawText = await chatOpenAiCompatibleText(activeModel.baseUrl || 'https://api.openai.com/v1', apiKey, modelName, userPrompt, 30_000, 'AI 伴读总结', systemPrompt, 2000);
        }
        const cleaned = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
        const parsed = JSON.parse(cleaned);
        if (parsed && (parsed.outline || parsed.keyTakeaways)) {
          aiSummaryData = {
            outline: Array.isArray(parsed.outline) ? parsed.outline : [],
            keyTakeaways: Array.isArray(parsed.keyTakeaways) ? parsed.keyTakeaways : [],
            generatedAt: new Date().toISOString(),
            modelUsed: `${activeModel.name || activeModel.provider} / ${modelName}`,
          };
        }
      } catch {
        // Fallback below
      }
    }

    if (!aiSummaryData) {
      aiSummaryData = {
        outline: [
          { timeSeconds: 0, title: '开篇综述', summary: existing.note.summary || existing.note.title },
        ],
        keyTakeaways: [
          `围绕《${existing.note.title}》展开的核心知识提炼`,
          `来源平台: ${existing.note.sourceType.toUpperCase()}`,
        ],
        generatedAt: new Date().toISOString(),
        modelUsed: 'heuristic-extractor',
      };
    }

    const updated = this.knowledgeStore.updateNote(noteId, { aiSummary: aiSummaryData });
    if (!updated) throw new Error('Failed to update note with AI summary');
    return updated;
  }

  async createTask(input: CreateTaskInput): Promise<{ task: MonitorTask; created: boolean }> {
    const sourceType = normalizeSourceType(requireNonEmpty(input.sourceType, 'sourceType'));
    requireSupportedSource(sourceType);
    const monitors = normalizeMonitorSources(sourceType, input.monitors, input.target);
    const target = monitors[0]?.target ?? '';
    const now = this.now().toISOString();
    const taskFile = await this.taskStore.load();
    const taskId = taskIdFor(sourceType, monitors);
    const existingById = taskFile.tasks.find((task) => task.id === taskId);
    const existingByName = input.name?.trim()
      ? taskFile.tasks.find((task) => task.source.type === sourceType && task.name === input.name?.trim())
      : undefined;
    const existing = existingById ?? existingByName;
    const nextMonitors = existing && existing.id !== taskId
      ? mergeMonitorSources(existing.monitors?.length ? existing.monitors : [{ ...existing.source, filters: existing.filters, scan: existing.scan }], monitors)
      : monitors;
    const nextTask: MonitorTask = {
      id: existing?.id ?? taskId,
      name: input.name?.trim() || defaultTaskName(sourceType, target),
      enabled: input.enabled ?? true,
      profile: normalizeTaskProfile(input.profile),
      monitors: nextMonitors,
      source: { type: sourceType, target: nextMonitors[0]?.target ?? target },
      schedule: { intervalMs: normalizeInterval(input.intervalMs) },
      filters: { keywords: normalizeKeywords(input.keywords) },
      scan: { body: true, comments: false, images: false, ocr: false },
      ai: {
        strategy: normalizeAiStrategy(input.aiStrategy),
        review: normalizeAiReviewConfig({
          enabled: input.aiReviewEnabled,
          instructions: input.aiReviewInstructions,
          intervalMs: input.aiReviewIntervalMs,
          maxItemsPerRun: input.aiReviewMaxItemsPerRun,
          maxItemsPerDay: input.aiReviewMaxItemsPerDay,
          maxItemsPerMonth: input.aiReviewMaxItemsPerMonth,
          mode: input.aiReviewMode,
          onError: input.aiReviewOnError,
        }),
      },
      notification: normalizeNotificationConfig({
        channel: normalizeNotificationChannel(input.notificationChannel),
        target: normalizeNotificationTarget(input.notificationTarget),
        template: input.notificationTemplate,
        deliveryMode: input.notificationDeliveryMode,
        batchMode: input.notificationBatchMode,
        batchCount: input.notificationBatchCount,
        batchWindowMs: input.notificationBatchWindowMs,
        quietHoursEnabled: input.quietHoursEnabled,
        quietHoursStart: input.quietHoursStart,
        quietHoursEnd: input.quietHoursEnd,
        maxNotificationsPerHour: input.maxNotificationsPerHour,
        retryDelayMs: input.notificationRetryDelayMs,
        maxAttempts: input.notificationMaxAttempts,
      }),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    if (existing) {
      taskFile.tasks = taskFile.tasks.map((task) => task.id === existing.id ? nextTask : task);
      await this.taskStore.save(taskFile);
      await this.refreshPendingOutboxNotifications(nextTask);
      return { task: nextTask, created: false };
    }

    taskFile.tasks.push(nextTask);
    await this.taskStore.save(taskFile);
    return { task: nextTask, created: true };
  }

  async listTasks(): Promise<Array<MonitorTask & { status: TaskStatusSummary }>> {
    const [taskFile, state] = await Promise.all([this.taskStore.load(), this.stateStore.load()]);
    return taskFile.tasks.map((task) => ({
      ...task,
      status: summarizeTaskState(state.taskRuns[task.id], task, this.now()),
    }));
  }

  async status(taskId?: string): Promise<{ tasks: Array<MonitorTask & { status: TaskStatusSummary }> }> {
    const tasks = await this.listTasks();
    return { tasks: taskId ? tasks.filter((task) => task.id === taskId) : tasks };
  }

  async updateTask(input: UpdateTaskInput): Promise<MonitorTask> {
    const taskFile = await this.taskStore.load();
    const index = taskFile.tasks.findIndex((task) => task.id === input.taskId);
    if (index === -1) throw new Error(`Task not found: ${input.taskId}`);
    const existing = taskFile.tasks[index];
    const monitors = input.monitors === undefined
      ? existing.monitors
      : normalizeMonitorSources(existing.source.type, input.monitors, existing.source.target);
    const target = monitors?.[0]?.target ?? existing.source.target;
    const updated: MonitorTask = {
      ...existing,
      name: input.name?.trim() || existing.name,
      enabled: input.enabled ?? existing.enabled,
      profile: input.profile === undefined ? existing.profile : normalizeTaskProfile(input.profile),
      monitors,
      source: { ...existing.source, target },
      schedule: { intervalMs: input.intervalMs === undefined ? existing.schedule.intervalMs : normalizeInterval(input.intervalMs) },
      filters: { ...existing.filters, keywords: input.keywords === undefined ? existing.filters.keywords : normalizeKeywords(input.keywords) },
      ai: {
        strategy: input.aiStrategy === undefined ? existing.ai.strategy : normalizeAiStrategy(input.aiStrategy),
        review: normalizeAiReviewConfig({
          enabled: input.aiReviewEnabled,
          instructions: input.aiReviewInstructions,
          intervalMs: input.aiReviewIntervalMs,
          maxItemsPerRun: input.aiReviewMaxItemsPerRun,
          maxItemsPerDay: input.aiReviewMaxItemsPerDay,
          maxItemsPerMonth: input.aiReviewMaxItemsPerMonth,
          mode: input.aiReviewMode,
          onError: input.aiReviewOnError,
        }, existing.ai.review),
      },
      notification: normalizeNotificationConfig({
        channel: input.notificationChannel === undefined ? existing.notification.channel : normalizeNotificationChannel(input.notificationChannel),
        target: input.notificationTarget === undefined ? existing.notification.target : normalizeNotificationTarget(input.notificationTarget),
        template: input.notificationTemplate,
        deliveryMode: input.notificationDeliveryMode,
        batchMode: input.notificationBatchMode,
        batchCount: input.notificationBatchCount,
        batchWindowMs: input.notificationBatchWindowMs,
        quietHoursEnabled: input.quietHoursEnabled,
        quietHoursStart: input.quietHoursStart,
        quietHoursEnd: input.quietHoursEnd,
        maxNotificationsPerHour: input.maxNotificationsPerHour,
        retryDelayMs: input.notificationRetryDelayMs,
        maxAttempts: input.notificationMaxAttempts,
      }, existing.notification),
      updatedAt: this.now().toISOString(),
    };
    taskFile.tasks[index] = updated;
    await this.taskStore.save(taskFile);
    await this.refreshPendingOutboxNotifications(updated);
    return updated;
  }

  private async refreshPendingOutboxNotifications(task: MonitorTask): Promise<void> {
    const state = await this.stateStore.load();
    const runState = state.taskRuns[task.id];
    if (!runState?.outbox?.length) return;
    let changed = false;
    const nextNotification = JSON.stringify(task.notification);
    runState.outbox = runState.outbox.map((item) => {
      if (item.status !== 'pending' && item.status !== 'failed') return item;
      if (JSON.stringify(item.notification) === nextNotification) return item;
      changed = true;
      return {
        ...item,
        notification: task.notification,
        updatedAt: this.now().toISOString(),
      };
    });
    if (changed) await this.stateStore.save(state);
  }

  async pauseTask(taskId: string): Promise<MonitorTask> {
    return this.updateTask({ taskId, enabled: false });
  }

  async resumeTask(taskId: string): Promise<MonitorTask> {
    return this.updateTask({ taskId, enabled: true });
  }

  async restoreTask(task: MonitorTask): Promise<MonitorTask> {
    const taskFile = await this.taskStore.load();
    const index = taskFile.tasks.findIndex((t) => t.id === task.id);
    if (index >= 0) {
      taskFile.tasks[index] = task;
    } else {
      taskFile.tasks.push(task);
    }
    await this.taskStore.save(taskFile);
    return task;
  }

  async clearTaskOutbox(input: ClearTaskOutboxInput): Promise<{ taskId: string; cleared: number }> {
    if (input.confirmClear !== true) throw new Error('confirmClear must be true');
    await this.requireTask(input.taskId);
    const state = await this.stateStore.load();
    const runState = state.taskRuns[input.taskId];
    const cleared = runState?.outbox.length ?? 0;
    if (runState) {
      runState.outbox = [];
      state.taskRuns[input.taskId] = runState;
      await this.stateStore.save(state);
    }
    return { taskId: input.taskId, cleared };
  }

  async deleteTask(input: DeleteTaskInput): Promise<{ taskId: string; deleted: boolean; stateDeleted: boolean }> {
    if (input.confirmDelete !== true) throw new Error('confirmDelete must be true');
    const taskFile = await this.taskStore.load();
    const before = taskFile.tasks.length;
    taskFile.tasks = taskFile.tasks.filter((task) => task.id !== input.taskId);
    if (taskFile.tasks.length === before) throw new Error(`Task not found: ${input.taskId}`);
    await this.taskStore.save(taskFile);

    const state = await this.stateStore.load();
    const stateDeleted = Boolean(state.taskRuns[input.taskId]);
    delete state.taskRuns[input.taskId];
    await this.stateStore.save(state);
    return { taskId: input.taskId, deleted: true, stateDeleted };
  }

  async runOnce(taskId: string): Promise<RunResult> {
    return this.engine.runOnce(taskId);
  }

  async reviewPendingOutbox(taskIds?: string[]): Promise<AiReviewRunResult> {
    return this.engine.reviewPendingOutbox({ taskIds });
  }

  async listAiReviewTasks(): Promise<{ reviewTasks: AiReviewTask[] }> {
    return this.aiReviewTaskStore.load();
  }

  async listAiModelConfigs(): Promise<{ modelConfigs: AiModelConfig[] }> {
    return this.aiModelConfigStore.load();
  }

  async upsertAiModelConfig(input: UpsertAiModelConfigInput): Promise<{ modelConfig: AiModelConfig; created: boolean }> {
    const modelFile = await this.aiModelConfigStore.load();
    const now = this.now().toISOString();
    const id = normalizeAiModelConfigId(input.id, input.name);
    const index = modelFile.modelConfigs.findIndex((config) => config.id === id);
    const existing = index === -1 ? undefined : modelFile.modelConfigs[index];
    const modelConfig = normalizeAiModelConfig(input, existing, now);
    if (index === -1) {
      modelFile.modelConfigs.push(modelConfig);
    } else {
      modelFile.modelConfigs[index] = modelConfig;
    }
    await this.aiModelConfigStore.save(modelFile);
    return { modelConfig, created: index === -1 };
  }

  async fetchAiModels(input: FetchAiModelsInput): Promise<FetchAiModelsResult> {
    const provider = normalizeAiModelConfigProvider(input.provider);
    const baseUrl = resolveAiModelBaseUrl(provider, input.baseUrl);
    const apiKey = normalizeOptionalText(input.apiKey, undefined, 4096) ?? apiKeyFromInputOrEnv(input.apiKeyEnv);
    const requestUrl = provider === 'ollama' ? ollamaTagsUrl(baseUrl) : aiModelsUrl(baseUrl);
    const startedAt = Date.now();
    const models = provider === 'ollama'
      ? await fetchOllamaModels(baseUrl)
      : await fetchOpenAiCompatibleModels(baseUrl, apiKey);
    return { provider, baseUrl, requestUrl, models, count: models.length, durationMs: Date.now() - startedAt };
  }

  async testAiModel(input: TestAiModelInput): Promise<TestAiModelResult> {
    const provider = normalizeAiModelConfigProvider(input.provider);
    const baseUrl = resolveAiModelBaseUrl(provider, input.baseUrl);
    const apiKey = normalizeOptionalText(input.apiKey, undefined, 4096) ?? apiKeyFromInputOrEnv(input.apiKeyEnv);
    const model = requireNonEmpty(input.model, 'model');
    const startedAt = Date.now();
    const result = provider === 'ollama'
      ? await testOllamaModel(baseUrl, model)
      : await testOpenAiCompatibleModel(baseUrl, apiKey, model);
    return { provider, baseUrl, model, durationMs: Date.now() - startedAt, ...result };
  }

  async organizePersona(input: OrganizePersonaInput): Promise<OrganizePersonaResult> {
    const modelFile = await this.aiModelConfigStore.load();
    const modelConfigId = requireNonEmpty(input.modelConfigId, 'modelConfigId');
    const config = modelFile.modelConfigs.find((item) => item.id === modelConfigId);
    if (!config) throw new Error(`AI model config not found: ${modelConfigId}`);
    const model = normalizeAiReviewModel(input.model, undefined, modelConfigId, modelFile.modelConfigs) ?? config.models[0];
    if (!model) throw new Error('model is required');
    const provider = normalizeAiModelConfigProvider(config.provider);
    const baseUrl = resolveAiModelBaseUrl(provider, config.baseUrl);
    const apiKey = normalizeOptionalText(input.apiKey, undefined, 4096) ?? apiKeyFromInputOrEnv(config.apiKeyEnv);
    const prompt = buildPersonaOrganizePrompt(input);
    const startedAt = Date.now();
    const text = provider === 'ollama'
      ? await chatOllamaText(baseUrl, model, prompt, PERSONA_ORGANIZE_TIMEOUT_MS, 'AI 整理人设', personaJsonSystemPrompt(), PERSONA_ORGANIZE_MAX_TOKENS)
      : await chatOpenAiCompatibleText(baseUrl, apiKey, model, prompt, PERSONA_ORGANIZE_TIMEOUT_MS, 'AI 整理人设', personaJsonSystemPrompt(), PERSONA_ORGANIZE_MAX_TOKENS);
    const files = parsePersonaOrganizeResult(text);
    return { modelConfigId, model, files, durationMs: Date.now() - startedAt };
  }

  async translatePersona(input: TranslatePersonaInput): Promise<TranslatePersonaResult> {
    const modelFile = await this.aiModelConfigStore.load();
    const modelConfigId = requireNonEmpty(input.modelConfigId, 'modelConfigId');
    const config = modelFile.modelConfigs.find((item) => item.id === modelConfigId);
    if (!config) throw new Error(`AI model config not found: ${modelConfigId}`);
    const model = normalizeAiReviewModel(input.model, undefined, modelConfigId, modelFile.modelConfigs) ?? config.models[0];
    if (!model) throw new Error('model is required');
    const provider = normalizeAiModelConfigProvider(config.provider);
    const baseUrl = resolveAiModelBaseUrl(provider, config.baseUrl);
    const apiKey = normalizeOptionalText(input.apiKey, undefined, 4096) ?? apiKeyFromInputOrEnv(config.apiKeyEnv);
    const targetLanguage = normalizeOptionalText(input.targetLanguage, 'targetLanguage', 80) ?? '中文';
    const targetFile = normalizePersonaTranslateTarget(input.targetFile);
    const options = normalizePersonaTranslateOptions(input);
    const startedAt = Date.now();
    const systemPrompt = targetFile === 'all' ? personaJsonSystemPrompt() : personaPlainTextSystemPrompt();
    const chat = (prompt: string) => provider === 'ollama'
      ? chatOllamaText(baseUrl, model, prompt, options.timeoutMs, 'AI 翻译人设', systemPrompt, options.maxTokens)
      : chatOpenAiCompatibleText(baseUrl, apiKey, model, prompt, options.timeoutMs, 'AI 翻译人设', systemPrompt, options.maxTokens);
    const files = targetFile === 'all'
      ? parsePersonaTranslateResult(await chat(buildPersonaTranslatePrompt(input, targetLanguage, targetFile)), input, targetFile)
      : await translateSinglePersonaFile(input, targetLanguage, targetFile, chat, options);
    return { modelConfigId, model, targetLanguage, targetFile, files, durationMs: Date.now() - startedAt };
  }

  async deleteAiModelConfig(input: DeleteAiModelConfigInput): Promise<{ id: string; deleted: boolean }> {
    if (input.confirmDelete !== true) throw new Error('confirmDelete must be true');
    const [modelFile, reviewFile] = await Promise.all([this.aiModelConfigStore.load(), this.aiReviewTaskStore.load()]);
    const usedBy = reviewFile.reviewTasks.find((task) => task.modelConfigId === input.id);
    if (usedBy) throw new Error(`AI model config is used by review task: ${usedBy.name}`);
    const before = modelFile.modelConfigs.length;
    modelFile.modelConfigs = modelFile.modelConfigs.filter((config) => config.id !== input.id);
    if (modelFile.modelConfigs.length === before) throw new Error(`AI model config not found: ${input.id}`);
    await this.aiModelConfigStore.save(modelFile);
    return { id: input.id, deleted: true };
  }

  async upsertAiReviewTask(input: UpsertAiReviewTaskInput): Promise<{ reviewTask: AiReviewTask; created: boolean }> {
    const [reviewFile, taskFile, modelFile] = await Promise.all([this.aiReviewTaskStore.load(), this.taskStore.load(), this.aiModelConfigStore.load()]);
    const now = this.now().toISOString();
    const id = normalizeAiReviewTaskId(input.id, input.name);
    const index = reviewFile.reviewTasks.findIndex((task) => task.id === id);
    const existing = index === -1 ? undefined : reviewFile.reviewTasks[index];
    const reviewTask = normalizeAiReviewTask(input, taskFile.tasks, modelFile.modelConfigs, existing, now);
    if (index === -1) {
      reviewFile.reviewTasks.push(reviewTask);
    } else {
      reviewFile.reviewTasks[index] = reviewTask;
    }
    await this.aiReviewTaskStore.save(reviewFile);
    await this.applyAiReviewTaskToMonitors(reviewTask);
    return { reviewTask, created: index === -1 };
  }

  async runAiReviewTask(reviewTaskId: string): Promise<{ reviewTask: AiReviewTask; result: AiReviewRunResult }> {
    const reviewFile = await this.aiReviewTaskStore.load();
    const reviewTask = reviewFile.reviewTasks.find((task) => task.id === reviewTaskId);
    if (!reviewTask) throw new Error(`AI review task not found: ${reviewTaskId}`);
    if (!reviewTask.enabled) {
      return { reviewTask, result: emptyControllerReviewResult(this.now().toISOString(), reviewTask.taskIds) };
    }
    const modelFile = await this.aiModelConfigStore.load();
    await this.applyAiReviewTaskToMonitors(reviewTask);
    const result = await this.engine.reviewPendingOutbox({
      taskIds: reviewTask.taskIds,
      aiReviewer: createReviewerForAiReviewTask(reviewTask, modelFile.modelConfigs, this.aiReviewer),
    });
    return { reviewTask, result };
  }

  async deleteAiReviewTask(input: DeleteAiReviewTaskInput): Promise<{ id: string; deleted: boolean }> {
    if (input.confirmDelete !== true) throw new Error('confirmDelete must be true');
    const reviewFile = await this.aiReviewTaskStore.load();
    const before = reviewFile.reviewTasks.length;
    reviewFile.reviewTasks = reviewFile.reviewTasks.filter((task) => task.id !== input.id);
    if (reviewFile.reviewTasks.length === before) throw new Error(`AI review task not found: ${input.id}`);
    await this.aiReviewTaskStore.save(reviewFile);
    return { id: input.id, deleted: true };
  }

  async recentEvents(taskId: string, limit = 10): Promise<{ taskId: string; outbox: OutboxItem[] }> {
    const state = await this.stateStore.load();
    const runState = state.taskRuns[taskId];
    return {
      taskId,
      outbox: (runState?.outbox ?? []).slice(-normalizeLimit(limit)),
    };
  }

  async recentRuns(taskId: string, limit = 10): Promise<{ taskId: string; runs: RunHistoryEntry[] }> {
    const state = await this.stateStore.load();
    const runState = state.taskRuns[taskId];
    return {
      taskId,
      runs: (runState?.runHistory ?? []).slice(-normalizeLimit(limit)),
    };
  }

  async notificationHistory(taskId: string, limit = 50): Promise<{ taskId: string; notifications: NotificationDeliveryHistoryEntry[] }> {
    const state = await this.stateStore.load();
    const runState = state.taskRuns[taskId];
    return {
      taskId,
      notifications: recentNotificationHistory(runState).slice(-normalizeLimit(limit)),
    };
  }

  async backupData(): Promise<BackupResult> {
    return backupData({ dataDir: this.dataDir, backupRoot: this.backupRoot });
  }

  async restoreData(input: RestoreDataInput): Promise<RestoreResult> {
    return restoreData({
      dataDir: this.dataDir,
      backupRoot: this.backupRoot,
      backupDir: input.backupDir,
      confirmRestore: input.confirmRestore,
    });
  }

  async previewNextNotification(taskId: string): Promise<NotificationPreviewResult> {
    await this.requireTask(taskId);
    const dueItems = await this.dueOutboxItems(taskId);
    const preview = previewOutbox(dueItems.slice(0, 1))[0];
    return {
      taskId,
      pendingCount: dueItems.length,
      preview,
      reason: preview ? undefined : 'outbox_empty',
    };
  }

  async sendNextNotification(taskId: string, input: SendNextNotificationInput = {}): Promise<NotificationSendResult> {
    const task = await this.requireTask(taskId);
    const dueItems = await this.dueOutboxItems(taskId);
    const item = dueItems[0];
    const preview = previewOutbox(item ? [item] : [])[0];

    if (!item || !preview) {
      return {
        taskId,
        sent: false,
        blocked: true,
        reason: 'outbox_empty',
        dryRun: true,
        outboxMutated: false,
        pendingCount: 0,
      };
    }

    if (task.notification.channel !== 'weixin') {
      return {
        taskId,
        sent: false,
        blocked: true,
        reason: 'notification_channel_not_weixin',
        dryRun: true,
        outboxMutated: false,
        pendingCount: dueItems.length,
        preview,
      };
    }

    if (input.confirmRealSend !== true) {
      const port = new OpenClawWeixinNotificationPort({
        openclawBin: this.notificationEnv.OPENCLAW_BIN,
        accountId: this.notificationEnv.WATCHTOWER_WEIXIN_ACCOUNT ?? this.notificationEnv.ROUZAO_WEIXIN_ACCOUNT ?? 'dry-run-account',
        target: this.notificationEnv.WATCHTOWER_WEIXIN_TARGET ?? this.notificationEnv.ROUZAO_WEIXIN_TARGET ?? 'dry-run@im.wechat',
        dryRun: true,
        timeoutMs: parseOptionalPositiveInteger(this.notificationEnv.WATCHTOWER_WEIXIN_TIMEOUT_MS),
      });
      await port.send([item]);
      return {
        taskId,
        sent: false,
        blocked: false,
        reason: 'dry_run',
        dryRun: true,
        outboxMutated: false,
        pendingCount: dueItems.length,
        preview,
        dryRunCommands: sanitizeDryRunCommands(port.dryRunSends),
      };
    }

    if (!this.allowRealNotifications) {
      return {
        taskId,
        sent: false,
        blocked: true,
        reason: 'real_send_disabled',
        dryRun: false,
        outboxMutated: false,
        pendingCount: dueItems.length,
        preview,
      };
    }

    if (this.notificationEnv.WATCHTOWER_WEIXIN_DRY_RUN !== '0') {
      return {
        taskId,
        sent: false,
        blocked: true,
        reason: 'dry_run_enabled',
        dryRun: false,
        outboxMutated: false,
        pendingCount: dueItems.length,
        preview,
      };
    }

    const port = this.configuredNotificationPort ?? new OpenClawWeixinNotificationPort({
      openclawBin: this.notificationEnv.OPENCLAW_BIN,
      accountId: this.notificationEnv.WATCHTOWER_WEIXIN_ACCOUNT ?? this.notificationEnv.ROUZAO_WEIXIN_ACCOUNT ?? '',
      target: this.notificationEnv.WATCHTOWER_WEIXIN_TARGET ?? this.notificationEnv.ROUZAO_WEIXIN_TARGET ?? '',
      dryRun: false,
      timeoutMs: parseOptionalPositiveInteger(this.notificationEnv.WATCHTOWER_WEIXIN_TIMEOUT_MS),
    });
    const engine = new MonitorEngine({
      taskStore: this.taskStore,
      stateStore: this.stateStore,
      adapters: {},
      notificationPort: port,
      now: this.now,
    });
    const result = await engine.flushOutbox(taskId, { limit: 1 });
    return {
      taskId,
      sent: result.delivered > 0,
      blocked: false,
      reason: result.delivered > 0 ? 'delivered' : 'delivery_failed',
      dryRun: false,
      outboxMutated: result.delivered > 0 || result.deliveryFailures > 0,
      pendingCount: Math.max(0, dueItems.length - result.delivered),
      preview,
      result,
    };
  }

  async getPendingNotifications(input: GetPendingNotificationsInput = {}): Promise<{ total: number; items: PendingNotificationItem[] }> {
    const tasks = await this.listTasks();
    const taskMap = new Map(tasks.map((t) => [t.id, t.name]));
    const state = await this.stateStore.load();
    const limit = Math.max(1, Math.min(input.limit ?? 20, 100));
    const result: PendingNotificationItem[] = [];

    const targetTaskIds = input.taskId ? [input.taskId] : Object.keys(state.taskRuns);

    for (const taskId of targetTaskIds) {
      const runState = state.taskRuns[taskId];
      if (!runState?.outbox) continue;
      const taskName = taskMap.get(taskId) || taskId;

      for (const item of runState.outbox) {
        if (input.status && item.status !== input.status) continue;
        if (!input.status && item.status !== 'pending' && item.status !== 'failed') continue;

        const previews = previewOutbox([item]);
        result.push({
          taskId,
          taskName,
          itemId: item.id,
          status: item.status,
          reason: item.reason,
          channel: item.notification?.channel || 'in_app',
          createdAt: item.createdAt,
          event: {
            source: item.event.source,
            title: item.event.title,
            author: item.event.author,
            url: item.event.url,
            body: item.event.body,
            publishedAt: item.event.publishedAt,
          },
          previewText: previews[0]?.notificationText || '',
        });
      }
    }

    result.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return {
      total: result.length,
      items: result.slice(0, limit),
    };
  }

  async dispatchNotification(input: DispatchNotificationInput): Promise<{ ok: boolean; message: string }> {
    await this.requireTask(input.taskId);
    const state = await this.stateStore.load();
    const runState = state.taskRuns[input.taskId];
    if (!runState) throw new Error(`Task run state not found: ${input.taskId}`);

    const itemIndex = runState.outbox.findIndex((item) => item.id === input.itemId);
    if (itemIndex === -1) throw new Error(`Outbox item not found: ${input.itemId}`);

    const item = runState.outbox[itemIndex]!;

    if (input.handledByAgent) {
      runState.outbox.splice(itemIndex, 1);
      const deliveryRecord = {
        itemId: item.id,
        sentAt: this.now().toISOString(),
        deliveredBy: 'external_agent',
        source: item.event.source,
        title: item.event.title,
        reason: item.reason,
      };
      (runState as any).notificationHistory = [
        ...((runState as any).notificationHistory || []).slice(-199),
        deliveryRecord,
      ];
      await this.stateStore.save(state);
      return { ok: true, message: `通知项 [${input.itemId}] 已由外部 Agent 标记处理完成，已从队列出队` };
    }

    if (this.configuredNotificationPort) {
      const report = await this.configuredNotificationPort.sendWithResults?.([item]);
      const res = report?.items[0];
      if (res?.ok) {
        runState.outbox.splice(itemIndex, 1);
        await this.stateStore.save(state);
        return { ok: true, message: `通知项 [${input.itemId}] 派发成功` };
      }
      return { ok: false, message: `派发失败: ${res?.error || '未知错误'}` };
    }

    return { ok: false, message: '系统未配置任何可用的通知端口' };
  }

  async sendInstantMessage(input: SendInstantMessageInput): Promise<{ ok: boolean; message: string }> {
    const dummyItem: OutboxItem = {
      id: `instant-${Date.now()}`,
      taskId: 'system',
      eventId: `event-${Date.now()}`,
      status: 'pending',
      attempts: 0,
      reason: 'Agent 触发实时消息',
      createdAt: this.now().toISOString(),
      updatedAt: this.now().toISOString(),
      event: {
        eventId: `event-${Date.now()}`,
        source: 'agent',
        sourceItemId: `instant-${Date.now()}`,
        title: input.title,
        body: input.body,
        url: input.url,
        capturedAt: this.now().toISOString(),
      },
      notification: {
        channel: input.channel || 'in_app',
      },
    };

    if (this.configuredNotificationPort) {
      const report = await this.configuredNotificationPort.sendWithResults?.([dummyItem]);
      const res = report?.items[0];
      if (res?.ok) {
        return { ok: true, message: `即时消息已成功发送至渠道 [${input.channel || 'in_app'}]` };
      }
      return { ok: false, message: `发送失败: ${res?.error || '未知错误'}` };
    }

    return { ok: false, message: '系统当前未配置通知分发端口' };
  }

  private async requireTask(taskId: string): Promise<MonitorTask> {
    const taskFile = await this.taskStore.load();
    const task = taskFile.tasks.find((item) => item.id === taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    return task;
  }

  private async dueOutboxItems(taskId: string): Promise<OutboxItem[]> {
    const state = await this.stateStore.load();
    const runState = state.taskRuns[taskId];
    return (runState?.outbox ?? []).filter((item) => item.status === 'pending' || item.status === 'failed');
  }

  private async applyAiReviewTaskToMonitors(reviewTask: AiReviewTask): Promise<void> {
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
            enabled: reviewTask.enabled,
            ...(reviewTask.instructions ? { instructions: reviewTask.instructions } : {}),
            ...(reviewTask.intervalMs === undefined ? {} : { intervalMs: reviewTask.intervalMs }),
            ...(reviewTask.maxItemsPerRun === undefined ? {} : { maxItemsPerRun: reviewTask.maxItemsPerRun }),
            ...(reviewTask.maxItemsPerDay === undefined ? {} : { maxItemsPerDay: reviewTask.maxItemsPerDay }),
            ...(reviewTask.maxItemsPerMonth === undefined ? {} : { maxItemsPerMonth: reviewTask.maxItemsPerMonth }),
            ...(reviewTask.mode ? { mode: reviewTask.mode } : {}),
            ...(reviewTask.onError ? { onError: reviewTask.onError } : {}),
          },
        },
        updatedAt: this.now().toISOString(),
      };
    });
    if (changed) await this.taskStore.save(taskFile);
  }
}

export interface NotificationPreviewResult {
  taskId: string;
  pendingCount: number;
  preview?: OutboxPreview;
  reason?: 'outbox_empty';
}

export interface SendNextNotificationInput {
  confirmRealSend?: boolean;
}

export interface NotificationSendResult {
  taskId: string;
  sent: boolean;
  blocked: boolean;
  reason: 'outbox_empty' | 'notification_channel_not_weixin' | 'dry_run' | 'real_send_disabled' | 'dry_run_enabled' | 'delivered' | 'delivery_failed';
  dryRun: boolean;
  outboxMutated: boolean;
  pendingCount: number;
  preview?: OutboxPreview;
  dryRunCommands?: Array<{ file: string; args: string[]; text: string }>;
  result?: { delivered: number; deliveryFailures: number };
}

export interface TaskStatusSummary {
  baselineEstablished: boolean;
  seenCount: number;
  monitors: MonitorStatusSummary[];
  outboxCount: number;
  pendingOutboxCount: number;
  reviewPendingCount: number;
  reviewRejectedCount: number;
  reviewFailedCount: number;
  runHistoryCount: number;
  reviewHistoryCount: number;
  lastRunStatus?: string;
  lastRunAt?: string;
  nextRunAt?: string;
  due: boolean;
  lastError?: string;
  consecutiveFailures: number;
  recentNotifications: NotificationDeliveryHistoryEntry[];
  recentAiReviews: AiReviewHistoryEntry[];
  aiReviewUsageToday: {
    date: string;
    reviewed: number;
    maxItemsPerDay?: number;
    month: string;
    reviewedThisMonth: number;
    maxItemsPerMonth?: number;
  };
}

export interface MonitorStatusSummary {
  id: string;
  label?: string;
  target: string;
  baselineEstablished: boolean;
  seenCount: number;
  lastRunAt?: string;
  lastError?: string;
  consecutiveFailures: number;
}

function emptyControllerReviewResult(checkedAt: string, taskIds: string[]): AiReviewRunResult {
  return {
    checkedAt,
    reviewed: 0,
    deferred: 0,
    approved: 0,
    rejected: 0,
    failures: 0,
    delivered: 0,
    deliveryFailures: 0,
    taskIds,
  };
}

class NoopNotificationPort implements NotificationPort {
  async send(_items: OutboxItem[]): Promise<void> {}
}

function recentNotificationHistory(runState: MonitorState['taskRuns'][string] | undefined): NotificationDeliveryHistoryEntry[] {
  return [
    ...(runState?.notificationHistory ?? []).map((item) => ({ ...item, status: item.status ?? 'sent' as const })),
    ...(runState?.failedNotificationHistory ?? []),
  ].sort((left, right) => Date.parse(historyTimestamp(left)) - Date.parse(historyTimestamp(right)));
}

function historyTimestamp(item: NotificationDeliveryHistoryEntry): string {
  return item.status === 'failed' ? item.failedAt : item.sentAt;
}

function summarizeTaskState(runState: MonitorState['taskRuns'][string] | undefined, task: MonitorTask, now: Date): TaskStatusSummary {
  const nextRunAt = calculateNextRunAt(runState?.lastRunAt, task);
  const today = now.toISOString().slice(0, 10);
  const month = now.toISOString().slice(0, 7);
  const reviewedToday = runState?.reviewUsage?.date === today ? runState.reviewUsage.reviewed : 0;
  const reviewedThisMonth = runState?.reviewUsage?.month === month ? runState.reviewUsage.reviewedThisMonth ?? 0 : 0;
  const monitors = summarizeMonitorStates(runState, task);
  return {
    baselineEstablished: monitors.length > 0 && monitors.every((monitor) => monitor.baselineEstablished),
    seenCount: runState?.monitorRuns ? aggregateMonitorSeenCount(runState) : runState?.seenEventIds.length ?? 0,
    monitors,
    outboxCount: runState?.outbox.length ?? 0,
    pendingOutboxCount: runState?.outbox.filter((item) => item.status === 'pending' || item.status === 'failed').length ?? 0,
    reviewPendingCount: runState?.outbox.filter((item) => item.status === 'review_pending').length ?? 0,
    reviewRejectedCount: runState?.outbox.filter((item) => item.status === 'review_rejected').length ?? 0,
    reviewFailedCount: runState?.outbox.filter((item) => item.status === 'review_failed').length ?? 0,
    runHistoryCount: runState?.runHistory?.length ?? 0,
    reviewHistoryCount: runState?.reviewHistory?.length ?? 0,
    lastRunStatus: runState?.runHistory?.at(-1)?.status,
    lastRunAt: runState?.lastRunAt,
    nextRunAt,
    due: task.enabled && (!nextRunAt || Date.parse(nextRunAt) <= now.getTime()),
    lastError: runState?.lastError,
    consecutiveFailures: runState?.consecutiveFailures ?? 0,
    recentNotifications: recentNotificationHistory(runState).slice(-3).reverse(),
    recentAiReviews: (runState?.reviewHistory ?? []).slice(-5).reverse(),
    aiReviewUsageToday: {
      date: today,
      reviewed: reviewedToday,
      ...(task.ai.review?.maxItemsPerDay === undefined ? {} : { maxItemsPerDay: task.ai.review.maxItemsPerDay }),
      month,
      reviewedThisMonth,
      ...(task.ai.review?.maxItemsPerMonth === undefined ? {} : { maxItemsPerMonth: task.ai.review.maxItemsPerMonth }),
    },
  };
}

function summarizeMonitorStates(runState: MonitorState['taskRuns'][string] | undefined, task: MonitorTask): MonitorStatusSummary[] {
  return effectiveStatusMonitors(task).map((monitor) => {
    const id = monitorStatusId(monitor, task);
    const monitorRun = runState?.monitorRuns?.[id];
    const legacyBaseline = runState?.monitorRuns ? false : runState?.baselineEstablished === true;
    return {
      id,
      ...(monitor.label ? { label: monitor.label } : {}),
      target: monitor.target,
      baselineEstablished: monitorRun?.baselineEstablished ?? legacyBaseline,
      seenCount: monitorRun?.seenEventIds.length ?? (legacyBaseline ? runState?.seenEventIds.length ?? 0 : 0),
      lastRunAt: monitorRun?.lastRunAt ?? runState?.lastRunAt,
      lastError: monitorRun?.lastError,
      consecutiveFailures: monitorRun?.consecutiveFailures ?? 0,
    };
  });
}

function aggregateMonitorSeenCount(runState: NonNullable<MonitorState['taskRuns'][string]>): number {
  const seen = new Set<string>();
  for (const monitorRun of Object.values(runState.monitorRuns ?? {})) {
    for (const eventId of monitorRun.seenEventIds) seen.add(eventId);
  }
  return seen.size;
}

function effectiveStatusMonitors(task: MonitorTask): MonitorSource[] {
  return task.monitors?.length
    ? task.monitors
    : [{ id: 'default', type: task.source.type, target: task.source.target, filters: task.filters, scan: task.scan }];
}

function monitorStatusId(monitor: MonitorSource, task: MonitorTask): string {
  return monitor.id ?? `${monitor.type ?? task.source.type}:${monitor.target}`;
}

function taskIdFor(sourceType: string, monitors: MonitorSource[]): string {
  const stableMonitors = monitors.map((monitor) => ({
    type: monitor.type ?? sourceType,
    target: monitor.target,
    keywords: monitor.filters?.keywords ?? [],
  }));
  const hash = createHash('sha256').update(`${sourceType}\n${JSON.stringify(stableMonitors)}`).digest('hex').slice(0, 10);
  return `${sourceType}:${hash}`;
}

function defaultTaskName(sourceType: string, target: string): string {
  return `${sourceType} ${target}`.slice(0, 120);
}

function normalizeInterval(intervalMs: number | undefined): number {
  if (intervalMs === undefined) return 300_000;
  if (!Number.isInteger(intervalMs) || intervalMs < 60_000) throw new Error('intervalMs must be an integer >= 60000');
  return intervalMs;
}

function normalizeAiStrategy(strategy: AiInterventionStrategy | undefined): AiInterventionStrategy {
  if (strategy === undefined) return 'rules_only';
  if (strategy === 'rules_only' || strategy === 'ai_on_suspect' || strategy === 'ai_on_new_item') return strategy;
  throw new Error('aiStrategy must be rules_only, ai_on_suspect, or ai_on_new_item');
}

function normalizeAiReviewConfig(input: AiReviewConfig, existing?: AiReviewConfig): AiReviewConfig | undefined {
  const hasInput = input.enabled !== undefined
    || input.instructions !== undefined
    || input.intervalMs !== undefined
    || input.maxItemsPerRun !== undefined
    || input.maxItemsPerDay !== undefined
    || input.maxItemsPerMonth !== undefined
    || input.mode !== undefined
    || input.onError !== undefined;
  if (!hasInput) return existing;

  const enabled = input.enabled ?? existing?.enabled ?? false;
  const instructions = normalizeOptionalText(input.instructions, existing?.instructions, 2_000);
  const intervalMs = input.intervalMs === undefined
    ? existing?.intervalMs
    : normalizeAiReviewInterval(input.intervalMs);
  const maxItemsPerRun = input.maxItemsPerRun === undefined
    ? existing?.maxItemsPerRun
    : normalizeAiReviewMaxItemsPerRun(input.maxItemsPerRun);
  const maxItemsPerDay = input.maxItemsPerDay === undefined
    ? existing?.maxItemsPerDay
    : normalizeAiReviewMaxItemsPerDay(input.maxItemsPerDay);
  const maxItemsPerMonth = input.maxItemsPerMonth === undefined
    ? existing?.maxItemsPerMonth
    : normalizeAiReviewMaxItemsPerMonth(input.maxItemsPerMonth);
  const mode = normalizeAiReviewMode(input.mode ?? existing?.mode);
  const onError = normalizeAiReviewOnError(input.onError ?? existing?.onError);

  if (!enabled && !instructions && intervalMs === undefined && maxItemsPerRun === undefined && maxItemsPerDay === undefined && maxItemsPerMonth === undefined && mode === undefined && onError === undefined) return undefined;

  return {
    enabled,
    ...(instructions ? { instructions } : {}),
    ...(intervalMs === undefined ? {} : { intervalMs }),
    ...(maxItemsPerRun === undefined ? {} : { maxItemsPerRun }),
    ...(maxItemsPerDay === undefined ? {} : { maxItemsPerDay }),
    ...(maxItemsPerMonth === undefined ? {} : { maxItemsPerMonth }),
    ...(mode ? { mode } : {}),
    ...(onError ? { onError } : {}),
  };
}

function normalizeAiReviewInterval(intervalMs: number): number {
  if (!Number.isInteger(intervalMs) || intervalMs < 60_000) throw new Error('aiReviewIntervalMs must be an integer >= 60000');
  return intervalMs;
}

function normalizeAiReviewMaxItemsPerRun(value: number): number | undefined {
  if (value === 0) return undefined;
  if (!Number.isInteger(value) || value < 1 || value > 100) throw new Error('aiReviewMaxItemsPerRun must be an integer from 1 to 100, or 0 for no limit');
  return value;
}

function normalizeAiReviewMaxItemsPerDay(value: number): number | undefined {
  if (value === 0) return undefined;
  if (!Number.isInteger(value) || value < 1 || value > 1000) throw new Error('aiReviewMaxItemsPerDay must be an integer from 1 to 1000, or 0 for no limit');
  return value;
}

function normalizeAiReviewMaxItemsPerMonth(value: number): number | undefined {
  if (value === 0) return undefined;
  if (!Number.isInteger(value) || value < 1 || value > 20000) throw new Error('aiReviewMaxItemsPerMonth must be an integer from 1 to 20000, or 0 for no limit');
  return value;
}

function normalizeAiReviewMode(mode: AiReviewConfig['mode'] | undefined): AiReviewConfig['mode'] | undefined {
  if (mode === undefined) return undefined;
  if (mode === 'strict' || mode === 'balanced' || mode === 'loose') return mode;
  throw new Error('aiReviewMode must be strict, balanced, or loose');
}

function normalizeAiReviewOnError(onError: AiReviewConfig['onError'] | undefined): AiReviewConfig['onError'] | undefined {
  if (onError === undefined) return undefined;
  if (onError === 'hold' || onError === 'send_by_rules') return onError;
  throw new Error('aiReviewOnError must be hold or send_by_rules');
}

function normalizeAiReviewTaskId(id: string | undefined, name: string | undefined): string {
  const raw = id?.trim() || name?.trim() || `review-${Date.now()}`;
  const normalized = raw
    .toLocaleLowerCase()
    .replace(/[^a-z0-9_.:-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return normalized || `review-${createHash('sha256').update(raw).digest('hex').slice(0, 10)}`;
}

function normalizeAiReviewTask(
  input: UpsertAiReviewTaskInput,
  tasks: MonitorTask[],
  modelConfigs: AiModelConfig[],
  existing: AiReviewTask | undefined,
  now: string,
): AiReviewTask {
  const taskIds = input.taskIds === undefined
    ? existing?.taskIds ?? []
    : normalizeAiReviewTaskIds(input.taskIds, tasks);
  if (taskIds.length === 0) throw new Error('AI review task must select at least one monitor task');
  const provider = normalizeAiReviewTaskProvider(input.provider ?? existing?.provider);
  const modelConfigId = normalizeAiReviewModelConfigId(input.modelConfigId, existing?.modelConfigId, provider, modelConfigs);
  const model = normalizeAiReviewModel(input.model, existing?.model, modelConfigId, modelConfigs);
  const modelConfig = modelConfigId ? modelConfigs.find((config) => config.id === modelConfigId) : undefined;
  const intervalMs = input.intervalMs === undefined
    ? existing?.intervalMs
    : normalizeAiReviewInterval(input.intervalMs);
  const maxItemsPerRun = input.maxItemsPerRun === undefined
    ? existing?.maxItemsPerRun
    : normalizeAiReviewMaxItemsPerRun(input.maxItemsPerRun);
  const maxItemsPerDay = input.maxItemsPerDay === undefined
    ? existing?.maxItemsPerDay
    : normalizeAiReviewMaxItemsPerDay(input.maxItemsPerDay);
  const maxItemsPerMonth = input.maxItemsPerMonth === undefined
    ? existing?.maxItemsPerMonth
    : normalizeAiReviewMaxItemsPerMonth(input.maxItemsPerMonth);
  return {
    id: existing?.id ?? normalizeAiReviewTaskId(input.id, input.name),
    name: normalizeOptionalText(input.name, existing?.name, 120) ?? 'AI 审核任务',
    enabled: input.enabled ?? existing?.enabled ?? true,
    taskIds,
    provider,
    ...(modelConfigId ? { modelConfigId } : {}),
    ...(model ? { model } : {}),
    ...(normalizeOptionalText(input.apiBaseUrl, modelConfig?.baseUrl ?? existing?.apiBaseUrl, 500) ? { apiBaseUrl: normalizeOptionalText(input.apiBaseUrl, modelConfig?.baseUrl ?? existing?.apiBaseUrl, 500) } : {}),
    ...(normalizeApiKeyEnv(input.apiKeyEnv, modelConfig?.apiKeyEnv ?? existing?.apiKeyEnv) ? { apiKeyEnv: normalizeApiKeyEnv(input.apiKeyEnv, modelConfig?.apiKeyEnv ?? existing?.apiKeyEnv) } : {}),
    ...(normalizeAiReviewMode(input.mode ?? existing?.mode) ? { mode: normalizeAiReviewMode(input.mode ?? existing?.mode) } : {}),
    ...(normalizeOptionalText(input.instructions, existing?.instructions, 2_000) ? { instructions: normalizeOptionalText(input.instructions, existing?.instructions, 2_000) } : {}),
    ...(intervalMs === undefined ? {} : { intervalMs }),
    ...(maxItemsPerRun === undefined ? {} : { maxItemsPerRun }),
    ...(maxItemsPerDay === undefined ? {} : { maxItemsPerDay }),
    ...(maxItemsPerMonth === undefined ? {} : { maxItemsPerMonth }),
    ...(normalizeAiReviewOnError(input.onError ?? existing?.onError) ? { onError: normalizeAiReviewOnError(input.onError ?? existing?.onError) } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

function normalizeAiModelConfigId(id: string | undefined, name: string | undefined): string {
  const raw = id?.trim() || name?.trim() || `model-${Date.now()}`;
  const normalized = raw
    .toLocaleLowerCase()
    .replace(/[^a-z0-9_.:-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return normalized || `model-${createHash('sha256').update(raw).digest('hex').slice(0, 10)}`;
}

function normalizeAiModelConfig(input: UpsertAiModelConfigInput, existing: AiModelConfig | undefined, now: string): AiModelConfig {
  const provider = normalizeAiModelConfigProvider(input.provider ?? existing?.provider);
  const models = input.models === undefined ? existing?.models ?? [] : normalizeAiModelList(input.models);
  return {
    id: existing?.id ?? normalizeAiModelConfigId(input.id, input.name),
    name: normalizeOptionalText(input.name, existing?.name, 120) ?? '模型配置',
    provider,
    ...(normalizeOptionalText(input.baseUrl, existing?.baseUrl, 500) ? { baseUrl: normalizeOptionalText(input.baseUrl, existing?.baseUrl, 500) } : {}),
    ...(normalizeApiKeyEnv(input.apiKeyEnv, existing?.apiKeyEnv) ? { apiKeyEnv: normalizeApiKeyEnv(input.apiKeyEnv, existing?.apiKeyEnv) } : {}),
    models,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

function normalizeAiModelConfigProvider(provider: AiModelConfig['provider'] | undefined): AiModelConfig['provider'] {
  if (provider === undefined || provider === 'openai_compatible') return 'openai_compatible';
  if (
    provider === 'openai' ||
    provider === 'deepseek' ||
    provider === 'ollama' ||
    provider === 'lm_studio' ||
    provider === 'moonshot' ||
    provider === 'zai' ||
    provider === 'volcengine' ||
    provider === 'cerebras' ||
    provider === 'custom'
  ) return provider;
  throw new Error('AI model config provider is not supported');
}

function resolveAiModelBaseUrl(provider: AiModelConfig['provider'], baseUrl: string | undefined): string {
  const explicit = normalizeOptionalText(baseUrl, undefined, 500);
  const defaults: Record<AiModelConfig['provider'], string> = {
    openai_compatible: '',
    openai: 'https://api.openai.com/v1',
    deepseek: 'https://api.deepseek.com/v1',
    ollama: 'http://127.0.0.1:11434',
    lm_studio: 'http://127.0.0.1:1234/v1',
    moonshot: 'https://api.moonshot.cn/v1',
    zai: 'https://open.bigmodel.cn/api/paas/v4',
    volcengine: '',
    cerebras: 'https://api.cerebras.ai/v1',
    custom: '',
  };
  const resolved = explicit ?? defaults[provider];
  if (!resolved) throw new Error('Base URL is required for this provider');
  const parsed = new URL(resolved);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('Base URL must be http or https');
  return parsed.toString().replace(/\/$/, '');
}

function aiModelsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/$/, '')}/models`;
}

function aiChatCompletionsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/$/, '')}/chat/completions`;
}

function ollamaTagsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/$/, '')}/api/tags`;
}

function ollamaChatUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/$/, '')}/api/chat`;
}

function apiKeyFromInputOrEnv(value: string | undefined): string | undefined {
  const text = normalizeOptionalText(value, undefined, 4096);
  if (!text) return undefined;
  if (looksLikeRawApiKey(text)) return text;
  const envName = normalizeApiKeyEnv(text, undefined);
  if (!envName) return undefined;
  return process.env[envName]?.trim() || undefined;
}

async function fetchOpenAiCompatibleModels(baseUrl: string, apiKey: string | undefined): Promise<string[]> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const url = aiModelsUrl(baseUrl);
  const response = await fetchWithTimeout(url, { method: 'GET', headers }, MODEL_FETCH_TIMEOUT_MS, '拉取模型列表');
  if (!response.ok) throw new Error(await httpErrorMessage(response, '拉取模型列表'));
  const payload = await response.json() as unknown;
  return normalizeFetchedModelNames(payload);
}

async function fetchOllamaModels(baseUrl: string): Promise<string[]> {
  const response = await fetchWithTimeout(ollamaTagsUrl(baseUrl), { method: 'GET', headers: { accept: 'application/json' } }, MODEL_FETCH_TIMEOUT_MS, '拉取 Ollama 模型列表');
  if (!response.ok) throw new Error(await httpErrorMessage(response, '拉取 Ollama 模型列表'));
  const payload = await response.json() as unknown;
  return normalizeFetchedModelNames(payload);
}

async function testOpenAiCompatibleModel(baseUrl: string, apiKey: string | undefined, model: string): Promise<Omit<TestAiModelResult, 'provider' | 'baseUrl' | 'model' | 'durationMs'>> {
  const url = aiChatCompletionsUrl(baseUrl);
  const headers: Record<string, string> = { accept: 'application/json', 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const response = await fetchWithTimeout(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: 'Reply with OK.' }],
      temperature: 0,
      max_tokens: 8,
    }),
  }, MODEL_TEST_TIMEOUT_MS, '测试模型调用');
  if (!response.ok) throw new Error(await httpErrorMessage(response, '测试模型调用'));
  const payload = await response.json() as unknown;
  return { requestUrl: url, ok: true, sampleText: extractChatSampleText(payload) };
}

async function testOllamaModel(baseUrl: string, model: string): Promise<Omit<TestAiModelResult, 'provider' | 'baseUrl' | 'model' | 'durationMs'>> {
  const url = ollamaChatUrl(baseUrl);
  const response = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: 'Reply with OK.' }],
      stream: false,
      options: { temperature: 0, num_predict: 8 },
    }),
  }, MODEL_TEST_TIMEOUT_MS, '测试 Ollama 模型调用');
  if (!response.ok) throw new Error(await httpErrorMessage(response, '测试 Ollama 模型调用'));
  const payload = await response.json() as unknown;
  return { requestUrl: url, ok: true, sampleText: extractChatSampleText(payload) };
}

function personaJsonSystemPrompt(): string {
  return '你是人设文件处理助手。只输出合法 JSON，不输出解释。';
}

function personaPlainTextSystemPrompt(): string {
  return '你是人设文件翻译助手。只翻译 source_text 里的原文。不要输出思考、分析、解释、前后缀或代码块。';
}

async function chatOpenAiCompatibleText(baseUrl: string, apiKey: string | undefined, model: string, prompt: string, timeoutMs: number, label = 'AI 处理人设', systemPrompt = personaJsonSystemPrompt(), maxTokens = 1800): Promise<string> {
  const url = aiChatCompletionsUrl(baseUrl);
  const headers: Record<string, string> = { accept: 'application/json', 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: prompt },
    ],
    temperature: 0.2,
    max_tokens: maxTokens,
  };
  if (isDeepSeekChatUrl(url) && systemPrompt === personaPlainTextSystemPrompt()) {
    body.reasoning_effort = 'low';
  }
  const response = await fetchWithTimeout(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  }, timeoutMs, label);
  if (!response.ok) throw new Error(await httpErrorMessage(response, label));
  const payload = await response.json() as unknown;
  if (label === 'AI 翻译人设' && chatFinishReason(payload) === 'length') {
    throw new AiOutputLengthError(`${label}被模型截断：${summarizeChatResponse(payload)}${emptyChatHint(payload)}（${url}）`);
  }
  const text = extractChatText(payload);
  if (!text) throw new Error(`${label}返回为空：${summarizeChatResponse(payload)}${emptyChatHint(payload)}（${url}）`);
  return text;
}

async function chatOllamaText(baseUrl: string, model: string, prompt: string, timeoutMs: number, label = 'AI 处理人设', systemPrompt = personaJsonSystemPrompt(), maxTokens = 1800): Promise<string> {
  const url = ollamaChatUrl(baseUrl);
  const response = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: prompt },
      ],
      stream: false,
      options: { temperature: 0.2, num_predict: maxTokens },
    }),
  }, timeoutMs, label);
  if (!response.ok) throw new Error(await httpErrorMessage(response, label));
  const payload = await response.json() as unknown;
  if (label === 'AI 翻译人设' && chatFinishReason(payload) === 'length') {
    throw new AiOutputLengthError(`${label}被模型截断：${summarizeChatResponse(payload)}${emptyChatHint(payload)}（${url}）`);
  }
  const text = extractChatText(payload);
  if (!text) throw new Error(`${label}返回为空：${summarizeChatResponse(payload)}${emptyChatHint(payload)}（${url}）`);
  return text;
}

function isDeepSeekChatUrl(url: string): boolean {
  try {
    return new URL(url).hostname.toLowerCase().includes('deepseek.com');
  } catch {
    return url.toLowerCase().includes('deepseek');
  }
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, label: string): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw new Error(`${label}超时：${Math.round(timeoutMs / 1000)} 秒内没有响应（${url}）`);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${label}失败：${message}（${url}）`);
  } finally {
    clearTimeout(timeout);
  }
}

async function httpErrorMessage(response: Response, label: string): Promise<string> {
  const body = await response.text().catch(() => '');
  const summary = body ? `；响应：${body.slice(0, 300)}` : '';
  return `${label}失败：HTTP ${response.status}${summary}（${response.url}）`;
}

function extractChatSampleText(payload: unknown): string | undefined {
  return extractChatText(payload).slice(0, 200) || undefined;
}

function extractChatText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const object = payload as Record<string, unknown>;
  const outputText = readTextPayload(object.output_text);
  if (outputText) return outputText;
  const choices = Array.isArray(object.choices) ? object.choices : [];
  const firstChoice = choices[0];
  if (firstChoice && typeof firstChoice === 'object') {
    const choice = firstChoice as Record<string, unknown>;
    const message = choice.message;
    if (message && typeof message === 'object') {
      const messageObject = message as Record<string, unknown>;
      for (const key of ['content', 'text']) {
        const text = readTextPayload(messageObject[key]);
        if (text) return text;
      }
    }
    const delta = choice.delta;
    if (delta && typeof delta === 'object') {
      const text = readTextPayload((delta as Record<string, unknown>).content);
      if (text) return text;
    }
    const choiceText = readTextPayload(choice.text);
    if (choiceText) return choiceText;
  }
  const message = object.message;
  if (message && typeof message === 'object') {
    const messageObject = message as Record<string, unknown>;
    for (const key of ['content', 'text']) {
      const text = readTextPayload(messageObject[key]);
      if (text) return text;
    }
  }
  const output = readResponsesOutput(object.output);
  if (output) return output;
  const response = readTextPayload(object.response);
  if (response) return response;
  return '';
}

function readTextPayload(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === 'string') return item;
        if (!item || typeof item !== 'object') return '';
        const object = item as Record<string, unknown>;
        return readTextPayload(object.text) || readTextPayload(object.content) || readTextPayload(object.output_text);
      })
      .filter(Boolean)
      .join('\n')
      .trim();
  }
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return readTextPayload(object.text) || readTextPayload(object.content) || readTextPayload(object.output_text);
  }
  return '';
}

function readResponsesOutput(value: unknown): string {
  if (!Array.isArray(value)) return '';
  return value
    .map((item) => {
      if (!item || typeof item !== 'object') return '';
      const object = item as Record<string, unknown>;
      return readTextPayload(object.content) || readTextPayload(object.text) || readTextPayload(object.output_text);
    })
    .filter(Boolean)
    .join('\n')
    .trim();
}

function summarizeChatResponse(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '响应不是 JSON 对象';
  const object = payload as Record<string, unknown>;
  const choices = Array.isArray(object.choices) ? object.choices : [];
  const firstChoice = choices[0] && typeof choices[0] === 'object' ? choices[0] as Record<string, unknown> : undefined;
  const finishReason = firstChoice?.finish_reason ? `finish_reason=${String(firstChoice.finish_reason)}` : '';
  const keys = `keys=${Object.keys(object).slice(0, 8).join(',') || 'none'}`;
  const message = firstChoice?.message && typeof firstChoice.message === 'object' ? firstChoice.message as Record<string, unknown> : undefined;
  const messageKeys = message ? `messageKeys=${Object.keys(message).slice(0, 8).join(',') || 'none'}` : '';
  return [keys, finishReason, messageKeys].filter(Boolean).join('；');
}

function chatFinishReason(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const object = payload as Record<string, unknown>;
  const choices = Array.isArray(object.choices) ? object.choices : [];
  const firstChoice = choices[0] && typeof choices[0] === 'object' ? choices[0] as Record<string, unknown> : undefined;
  return typeof firstChoice?.finish_reason === 'string' ? firstChoice.finish_reason : '';
}

function emptyChatHint(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const object = payload as Record<string, unknown>;
  const choices = Array.isArray(object.choices) ? object.choices : [];
  const firstChoice = choices[0] && typeof choices[0] === 'object' ? choices[0] as Record<string, unknown> : undefined;
  const message = firstChoice?.message && typeof firstChoice.message === 'object' ? firstChoice.message as Record<string, unknown> : undefined;
  const finishReason = typeof firstChoice?.finish_reason === 'string' ? firstChoice.finish_reason : '';
  const hasReasoning = Boolean(message && ('reasoning_content' in message || 'reasoning' in message));
  if (finishReason === 'length' && hasReasoning) return '；模型把输出额度用在思考内容上并被截断，未生成可写回正文。请重试，或换非思考/低推理模型';
  if (finishReason === 'length') return '；模型输出被长度限制截断，请重试或减少单次文本长度';
  if (hasReasoning) return '；响应只有思考内容，没有最终正文，请换非思考模型或重试';
  return '';
}

function buildPersonaOrganizePrompt(input: OrganizePersonaInput): string {
  const source = [
    input.cardJson ? `角色卡 JSON：\n${input.cardJson}` : '',
    input.soul ? `现有 SOUL.md：\n${input.soul}` : '',
    input.agents ? `现有 AGENTS.md：\n${input.agents}` : '',
    input.user ? `现有 USER.md：\n${input.user}` : '',
  ].filter(Boolean).join('\n\n---\n\n');
  if (!source.trim()) throw new Error('需要先上传/粘贴角色卡，或填写至少一个人设文件');
  return `请把下面材料保守整理成三份 Markdown 文件，并只输出 JSON：\n\n{\n  "soul": "SOUL.md 内容",\n  "agents": "AGENTS.md 内容，通常可以为空",\n  "user": "USER.md 内容，通常可以为空"\n}\n\n要求：\n- 主要目标是消除角色设定与 Agent 工具规则之间的冲突，不是强行填满三份文件。\n- soul 写角色核心设定、人设、语气、关系边界、场景、开场白和对话风格；角色卡导入内容默认应主要放在这里。\n- agents 只写角色卡自身明确包含的系统级行为规则、工具/能力约束或运行规则；不要写“微信助手”“Watchtower 管理”“OpenClaw 使用规则”等材料里没有出现的项目设定；没有明确内容就返回空字符串。\n- user 只写角色卡中明确提到的用户称呼、关系上下文或长期稳定资料；不要把角色人格、剧情背景或泛泛的 {{user}} 互动说明放进这里；没有明确资料就返回空字符串。\n- 保留角色卡原本设定，不要总结、删减或加入材料里没有出现的新设定。\n- 不要输出 JSON 之外的解释。\n\n材料：\n${source.slice(0, 60_000)}`;
}

function buildPersonaTranslatePrompt(input: TranslatePersonaInput, targetLanguage: string, targetFile: PersonaTranslateTarget): string {
  const source = personaTranslateSource(input, targetFile);
  if (!source.trim()) throw new Error('需要先填写或导入至少一个人设文件');
  if (targetFile !== 'all') {
    return `请把 <source_text> 里的 ${personaTranslateFileName(targetFile)} 内容翻译成${targetLanguage}。\n\n要求：\n- 只翻译 <source_text> 里面的原文，不要翻译本条指令。\n- 输出必须放在 <translation> 和 </translation> 之间。\n- <translation> 里面只能放翻译后的 ${personaTranslateFileName(targetFile)} 正文，不要输出思考、分析、解释、前后缀、JSON 或代码块。\n- 只翻译自然语言内容，保留 Markdown 结构、标题层级、列表、变量占位符和角色卡专用占位符，例如 {{char}}、{{user}}。\n- 不要总结、删减、改写设定，也不要加入材料里没有出现的新设定。\n\n<source_text>\n${source.slice(0, 60_000)}\n</source_text>`;
  }
  const targetDescription = targetFile === 'all' ? '下面所有有内容的人设文件' : `${personaTranslateFileName(targetFile)} 这一份人设文件`;
  return `请把${targetDescription}翻译成${targetLanguage}，并只输出 JSON：\n\n{\n  "soul": "翻译后的 SOUL.md 内容，未翻译则返回原文或空字符串",\n  "agents": "翻译后的 AGENTS.md 内容，未翻译则返回原文或空字符串",\n  "user": "翻译后的 USER.md 内容，未翻译则返回原文或空字符串"\n}\n\n要求：\n- 翻译对象是${targetFile === 'all' ? '全部有内容的人设文件' : personaTranslateFileName(targetFile)}。\n- 只翻译自然语言内容，保留 Markdown 结构、标题层级、列表、变量占位符和角色卡专用占位符，例如 {{char}}、{{user}}。\n- 不要总结、删减、改写设定，也不要加入材料里没有出现的新设定。\n- 没有被选为翻译对象的文件不要改写。\n- 不要输出 JSON 之外的解释。\n\n材料：\n${source.slice(0, 60_000)}`;
}

function personaTranslateSource(input: TranslatePersonaInput, targetFile: PersonaTranslateTarget): string {
  if (targetFile === 'soul') return input.soul ? `SOUL.md：\n${input.soul}` : '';
  if (targetFile === 'agents') return input.agents ? `AGENTS.md：\n${input.agents}` : '';
  if (targetFile === 'user') return input.user ? `USER.md：\n${input.user}` : '';
  return [
    input.soul ? `SOUL.md：\n${input.soul}` : '',
    input.agents ? `AGENTS.md：\n${input.agents}` : '',
    input.user ? `USER.md：\n${input.user}` : '',
  ].filter(Boolean).join('\n\n---\n\n');
}

function normalizePersonaTranslateTarget(value: unknown): PersonaTranslateTarget {
  return value === 'all' || value === 'agents' || value === 'user' || value === 'soul' ? value : 'soul';
}

function normalizePersonaTranslateOptions(input: TranslatePersonaInput): PersonaTranslateOptions {
  return {
    chunkChars: normalizeIntegerRange(input.chunkChars, PERSONA_TRANSLATE_CHUNK_CHARS, 600, 6_000, 'chunkChars'),
    timeoutMs: normalizeIntegerRange(input.timeoutSeconds, Math.round(PERSONA_TRANSLATE_TIMEOUT_MS / 1000), 30, 180, 'timeoutSeconds') * 1000,
    maxTokens: normalizeIntegerRange(input.maxTokens, PERSONA_TRANSLATE_MAX_TOKENS, 1_000, 16_000, 'maxTokens'),
    retryOnLength: input.retryOnLength === undefined ? true : input.retryOnLength !== false,
  };
}

function normalizeIntegerRange(value: number | undefined, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer from ${min} to ${max}`);
  return value;
}

function personaTranslateFileName(targetFile: PersonaTranslateTarget): string {
  if (targetFile === 'agents') return 'AGENTS.md';
  if (targetFile === 'user') return 'USER.md';
  if (targetFile === 'all') return '全部有内容的人设文件';
  return 'SOUL.md';
}

function parsePersonaTranslateResult(text: string, input: TranslatePersonaInput, targetFile: PersonaTranslateTarget): TranslatePersonaResult['files'] {
  const original = {
    soul: input.soul || '',
    agents: input.agents || '',
    user: input.user || '',
  };
  if (targetFile === 'all') return parsePersonaOrganizeResult(text);
  return { ...original, [targetFile]: parseSinglePersonaTranslation(text, targetFile) };
}

async function translateSinglePersonaFile(
  input: TranslatePersonaInput,
  targetLanguage: string,
  targetFile: Exclude<PersonaTranslateTarget, 'all'>,
  chat: (prompt: string) => Promise<string>,
  options: PersonaTranslateOptions,
): Promise<TranslatePersonaResult['files']> {
  const original = {
    soul: input.soul || '',
    agents: input.agents || '',
    user: input.user || '',
  };
  const source = original[targetFile];
  if (!source.trim()) throw new Error(`需要先填写 ${personaTranslateFileName(targetFile)} 内容`);
  const chunks = splitPersonaTextForTranslation(source, options.chunkChars);
  const translated = [];
  for (let index = 0; index < chunks.length; index += 1) {
    translated.push(await translatePersonaChunk(chunks[index], input, targetLanguage, targetFile, index + 1, chunks.length, chat, options, PERSONA_TRANSLATE_MAX_RETRIES));
  }
  return { ...original, [targetFile]: translated.join('\n\n').trim() };
}

async function translatePersonaChunk(
  text: string,
  input: TranslatePersonaInput,
  targetLanguage: string,
  targetFile: Exclude<PersonaTranslateTarget, 'all'>,
  index: number | string,
  total: number | string,
  chat: (prompt: string) => Promise<string>,
  options: PersonaTranslateOptions,
  retriesLeft: number,
): Promise<string> {
  const prompt = buildPersonaTranslateChunkPrompt(text, targetLanguage, targetFile, index, total);
  try {
    return parseSinglePersonaTranslation(await chat(prompt), targetFile);
  } catch (error) {
    if (!(error instanceof AiOutputLengthError) || !options.retryOnLength || retriesLeft <= 0 || text.length < 800) throw error;
    const subchunks = splitPersonaTextForTranslation(text, Math.max(600, Math.ceil(text.length / 2)));
    if (subchunks.length < 2) throw error;
    const translated = [];
    for (let subIndex = 0; subIndex < subchunks.length; subIndex += 1) {
      translated.push(await translatePersonaChunk(
        subchunks[subIndex],
        input,
        targetLanguage,
        targetFile,
        `${index}.${subIndex + 1}`,
        total,
        chat,
        options,
        retriesLeft - 1,
      ));
    }
    return translated.join('\n\n').trim();
  }
}

function buildPersonaTranslateChunkPrompt(text: string, targetLanguage: string, targetFile: PersonaTranslateTarget, index: number | string, total: number | string): string {
  return `请把 <source_text> 里的 ${personaTranslateFileName(targetFile)} 第 ${index}/${total} 段翻译成${targetLanguage}。\n\n要求：\n- 只翻译 <source_text> 里面的原文，不要翻译本条指令。\n- 输出必须放在 <translation> 和 </translation> 之间。\n- <translation> 里面只能放这一段翻译后的正文，不要输出思考、分析、解释、前后缀、JSON 或代码块。\n- 必须完整翻译这一段，从第一行到最后一行都要保留，不要因为看到结尾像元数据就省略。\n- 只翻译自然语言内容，保留 Markdown 结构、标题层级、列表、变量占位符和角色卡专用占位符，例如 {{char}}、{{user}}。\n- 不要总结、删减、改写设定，也不要加入材料里没有出现的新设定。\n\n<source_text>\n${text}\n</source_text>`;
}

function splitPersonaTextForTranslation(text: string, maxChars: number): string[] {
  const normalized = text.replace(/\r\n/g, '\n');
  if (normalized.length <= maxChars) return [normalized];
  const chunks: string[] = [];
  let current = '';
  for (const part of normalized.split(/(\n{2,})/)) {
    if (current && current.length + part.length > maxChars) {
      chunks.push(current.trimEnd());
      current = '';
    }
    if (part.length <= maxChars) {
      current += part;
      continue;
    }
    for (let start = 0; start < part.length; start += maxChars) {
      if (current) {
        chunks.push(current.trimEnd());
        current = '';
      }
      chunks.push(part.slice(start, start + maxChars));
    }
  }
  if (current.trim()) chunks.push(current.trimEnd());
  return chunks;
}

function parseSinglePersonaTranslation(text: string, targetFile: PersonaTranslateTarget): string {
  const trimmed = cleanPersonaTranslationText(text);
  if (!trimmed) throw new Error('AI 翻译结果为空，请重试');
  try {
    const object = JSON.parse(extractJsonObjectText(trimmed)) as Record<string, unknown>;
    const directValue = object[targetFile];
    if (typeof directValue === 'string' && directValue.trim()) return normalizeOrganizedPersonaText(directValue, targetFile);
    for (const key of ['translation', 'translated', 'translatedText', 'translated_text', 'text', 'content', 'result']) {
      const value = object[key];
      if (typeof value === 'string' && value.trim()) return normalizeOrganizedPersonaText(value, key);
    }
  } catch {
    // Plain text is the preferred response for single-file translation.
  }
  return normalizeOrganizedPersonaText(stripMarkdownFence(trimmed), targetFile);
}

function cleanPersonaTranslationText(text: string): string {
  let output = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  output = output.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '').trim();
  const tagged = output.match(/<translation>\s*([\s\S]*?)\s*<\/translation>/i)?.[1]?.trim();
  if (tagged) output = tagged;
  return stripMarkdownFence(output).trim();
}

function stripMarkdownFence(text: string): string {
  return text.match(/^```(?:markdown|md|text)?\s*([\s\S]*?)```$/i)?.[1]?.trim() || text;
}

function parsePersonaOrganizeResult(text: string): OrganizePersonaResult['files'] {
  const jsonText = extractJsonObjectText(text);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('AI 整理结果不是合法 JSON，请换模型或重试');
  }
  if (!parsed || typeof parsed !== 'object') throw new Error('AI 整理结果格式不正确');
  const object = parsed as Record<string, unknown>;
  return {
    soul: normalizeOrganizedPersonaText(object.soul, 'soul'),
    agents: normalizeOrganizedPersonaText(object.agents, 'agents'),
    user: normalizeOrganizedPersonaText(object.user, 'user'),
  };
}

function extractJsonObjectText(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim();
  const candidate = fenced || trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) throw new Error('AI 整理结果没有 JSON 对象');
  return candidate.slice(start, end + 1);
}

function normalizeOrganizedPersonaText(value: unknown, name: string): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new Error(`AI 整理结果里的 ${name} 必须是字符串`);
  return value.trim().slice(0, 200_000);
}

function looksLikeRawApiKey(value: string): boolean {
  return /^(sk-|ak-|eyJ|[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{12,})/.test(value.trim());
}

function normalizeFetchedModelNames(payload: unknown): string[] {
  const rows = extractModelRows(payload);
  const names = rows
    .map((row) => modelNameFromRow(row))
    .filter((name): name is string => Boolean(name));
  return normalizeAiModelList(names);
}

function extractModelRows(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') throw new Error('model list response is not an object');
  const object = payload as Record<string, unknown>;
  if (Array.isArray(object.data)) return object.data;
  if (Array.isArray(object.models)) return object.models;
  throw new Error('model list response does not contain a model array');
}

function modelNameFromRow(row: unknown): string | undefined {
  if (typeof row === 'string') return row;
  if (!row || typeof row !== 'object') return undefined;
  const object = row as Record<string, unknown>;
  const value = object.id ?? object.name ?? object.model;
  return typeof value === 'string' ? value : undefined;
}

function normalizeAiModelList(models: string[]): string[] {
  const normalized = [...new Set(models.map((model) => model.trim()).filter(Boolean))];
  if (normalized.length > 100) throw new Error('AI model config may contain at most 100 models');
  const tooLong = normalized.find((model) => model.length > 120);
  if (tooLong) throw new Error('AI model name must be 120 characters or fewer');
  return normalized;
}

function normalizeAiReviewModelConfigId(
  value: string | undefined,
  existing: string | undefined,
  provider: AiReviewTask['provider'],
  modelConfigs: AiModelConfig[],
): string | undefined {
  const id = normalizeOptionalText(value, existing, 120);
  if (provider !== 'custom_api') return undefined;
  if (!id) throw new Error('AI review task must select a model config when using custom API');
  if (!modelConfigs.some((config) => config.id === id)) throw new Error(`AI model config not found: ${id}`);
  return id;
}

function normalizeAiReviewModel(
  value: string | undefined,
  existing: string | undefined,
  modelConfigId: string | undefined,
  modelConfigs: AiModelConfig[],
): string | undefined {
  const model = normalizeOptionalText(value, existing, 120);
  if (!modelConfigId) return model;
  if (!model) throw new Error('AI review task must select a model from selected config');
  const config = modelConfigs.find((item) => item.id === modelConfigId);
  if (config && !config.models.includes(model)) throw new Error(`AI model is not in selected config: ${model}`);
  return model;
}

function normalizeAiReviewTaskIds(taskIds: string[], tasks: MonitorTask[]): string[] {
  const known = new Set(tasks.map((task) => task.id));
  const normalized = [...new Set(taskIds.map((taskId) => taskId.trim()).filter(Boolean))];
  const unknown = normalized.find((taskId) => !known.has(taskId));
  if (unknown) throw new Error(`Unknown monitor task for AI review: ${unknown}`);
  if (normalized.length > 50) throw new Error('AI review task may select at most 50 monitor tasks');
  return normalized;
}

function normalizeAiReviewTaskProvider(provider: AiReviewTask['provider'] | undefined): AiReviewTask['provider'] {
  if (provider === undefined || provider === 'openclaw_default') return 'openclaw_default';
  if (provider === 'custom_api') return provider;
  throw new Error('AI review provider must be openclaw_default or custom_api');
}

function normalizeApiKeyEnv(value: string | undefined, existing: string | undefined): string | undefined {
  const key = normalizeOptionalText(value, existing, 120);
  if (!key) return undefined;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error('apiKeyEnv must be an environment variable name');
  return key;
}

function normalizeOptionalText(value: string | undefined, existing: string | undefined, maxLength: number): string | undefined {
  if (value === undefined) return existing;
  const text = value.trim();
  if (!text) return undefined;
  if (text.length > maxLength) throw new Error(`text must be ${maxLength} characters or fewer`);
  return text;
}

function normalizeKeywords(keywords: string[] | undefined): string[] {
  const normalized = [...new Set((keywords ?? []).map((keyword) => keyword.trim()).filter(Boolean))];
  if (normalized.length > 20) throw new Error('keywords must contain at most 20 items');
  const tooLong = normalized.find((keyword) => keyword.length > 80);
  if (tooLong) throw new Error('keywords must be 80 characters or fewer');
  return normalized;
}

function normalizeMonitorSources(sourceType: string, monitors: MonitorSource[] | undefined, legacyTarget?: string): MonitorSource[] {
  const rawMonitors = monitors?.length
    ? monitors
    : [{ target: normalizeTarget(sourceType, legacyTarget) }];
  if (rawMonitors.length > 20) throw new Error('monitors must contain at most 20 items');

  const normalized = rawMonitors.map((monitor, index) => {
    const monitorType = monitor.type === undefined ? sourceType : normalizeSourceType(monitor.type);
    requireSupportedSource(monitorType);
    const target = normalizeTarget(monitorType, monitor.target);
    const label = normalizeOptionalText(monitor.label, undefined, 120);
    const keywords = normalizeKeywords(monitor.filters?.keywords);
    const caseSensitive = monitor.filters?.caseSensitive === true ? true : undefined;
    return {
      id: normalizeMonitorId(monitor.id, monitorType, target, index),
      type: monitorType,
      target,
      ...(label ? { label } : {}),
      filters: { keywords, ...(caseSensitive ? { caseSensitive } : {}) },
      scan: {
        ...(monitor.scan?.body === undefined ? {} : { body: monitor.scan.body === true }),
        ...(monitor.scan?.comments === undefined ? {} : { comments: monitor.scan.comments === true }),
        ...(monitor.scan?.images === undefined ? {} : { images: monitor.scan.images === true }),
        ...(monitor.scan?.ocr === undefined ? {} : { ocr: monitor.scan.ocr === true }),
      },
    };
  });
  const ids = new Set<string>();
  for (const monitor of normalized) {
    if (ids.has(monitor.id)) throw new Error('monitor ids must be unique');
    ids.add(monitor.id);
  }
  return normalized;
}

function normalizeMonitorId(value: string | undefined, sourceType: string, target: string, index: number): string {
  const trimmed = value?.trim();
  if (trimmed) {
    if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(trimmed)) throw new Error('monitor id must contain only letters, numbers, underscore, dot, colon, or hyphen');
    return trimmed;
  }
  const hash = createHash('sha256').update(`${sourceType}\n${target}\n${index}`).digest('hex').slice(0, 8);
  return `monitor-${index + 1}-${hash}`;
}

function mergeMonitorSources(existing: MonitorSource[], incoming: MonitorSource[]): MonitorSource[] {
  const seen = new Set<string>();
  const merged: MonitorSource[] = [];
  for (const monitor of [...existing, ...incoming]) {
    const key = JSON.stringify({
      type: monitor.type,
      target: monitor.target,
      keywords: monitor.filters?.keywords ?? [],
      caseSensitive: monitor.filters?.caseSensitive === true,
      body: monitor.scan?.body === true,
      comments: monitor.scan?.comments === true,
      images: monitor.scan?.images === true,
      ocr: monitor.scan?.ocr === true,
    });
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(monitor);
  }
  return merged;
}

function normalizeTaskProfile(value: TaskProfile | undefined): TaskProfile {
  if (value === undefined) return 'test';
  if (value === 'test' || value === 'production') return value;
  throw new Error('profile must be test or production');
}

function normalizeLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit <= 0 || limit > 100) throw new Error('limit must be an integer from 1 to 100');
  return limit;
}

function requireNonEmpty(value: string | undefined, name: string): string {
  const trimmed = value?.trim() ?? '';
  if (!trimmed) throw new Error(`${name} is required`);
  return trimmed;
}

function requireSupportedSource(sourceType: string): void {
  if (!supportedSourceTypes().includes(sourceType)) {
    throw new Error(`Unsupported sourceType: ${sourceType}`);
  }
}

function calculateNextRunAt(lastRunAt: string | undefined, task: MonitorTask): string | undefined {
  if (!task.enabled) return undefined;
  if (!lastRunAt) return undefined;
  const parsed = Date.parse(lastRunAt);
  if (Number.isNaN(parsed)) return undefined;
  return new Date(parsed + task.schedule.intervalMs).toISOString();
}

function normalizeTarget(sourceType: string, value: string | undefined): string {
  const target = requireNonEmpty(value, 'target');
  if (target.length > 2_000) throw new Error('target must be 2000 characters or fewer');
  if (sourceType === 'agent-reach:rss' || sourceType === 'agent-reach:web') {
    requireHttpUrl(target, 'target');
  }
  if (sourceType === 'agent-reach:taobao' || sourceType === 'agent-reach:tmall' || sourceType === 'agent-reach:weidian' || sourceType === 'agent-reach:douyin-shop') {
    validateMarketplaceTarget(sourceType, target);
  }
  if (sourceType === 'agent-reach:v2ex') {
    const isBuiltIn = target === 'hot' || target.startsWith('node:');
    if (!isBuiltIn && !isHttpUrl(target)) throw new Error('target for v2ex must be hot, node:<name>, or an http/https URL');
  }
  if (sourceType === 'agent-reach:github') {
    validateGithubTarget(target);
  }
  if (sourceType === 'agent-reach:youtube') {
    validateYoutubeTarget(target);
  }
  if (sourceType === 'agent-reach:bilibili') {
    validateBilibiliTarget(target);
  }
  if (sourceType === 'agent-reach:xiaohongshu') {
    validateXiaohongshuTarget(target);
  }
  if (sourceType === 'agent-reach:twitter' || sourceType === 'agent-reach:reddit' || sourceType === 'agent-reach:facebook' || sourceType === 'agent-reach:instagram' || sourceType === 'agent-reach:xueqiu' || sourceType === 'agent-reach:douyin') {
    validateOpenCliSocialTarget(sourceType, target);
  }
  return target;
}

function normalizeNotificationChannel(value: string | undefined): string {
  const channel = value?.trim().toLowerCase() || 'noop';
  const supported = ['noop', 'weixin', 'in_app', 'webhook', 'bark'];
  if (supported.includes(channel)) {
    return channel;
  }
  throw new Error(`notificationChannel must be one of: ${supported.join(', ')}`);
}

function normalizeNotificationTarget(value: string | undefined): string | undefined {
  const target = value?.trim();
  if (!target) return undefined;
  if (target.length > 256) throw new Error('notificationTarget must be 256 characters or fewer');
  return target;
}

function normalizeNotificationConfig(
  input: {
    channel: string;
    target?: string;
    template?: string;
    deliveryMode?: NotificationConfig['deliveryMode'];
    batchMode?: NotificationBatchMode;
    batchCount?: number;
    batchWindowMs?: number;
    quietHoursEnabled?: boolean;
    quietHoursStart?: string;
    quietHoursEnd?: string;
    maxNotificationsPerHour?: number;
    retryDelayMs?: number;
    maxAttempts?: number;
  },
  existing?: NotificationConfig,
): NotificationConfig {
  const template = normalizeOptionalText(input.template, existing?.template, 2_000);
  const deliveryMode = normalizeNotificationDeliveryMode(input.deliveryMode ?? existing?.deliveryMode);
  const messageBatch = normalizeNotificationBatch(input, existing);
  const quietHours = normalizeQuietHours(input, existing);
  const rateLimit = normalizeNotificationRateLimit(input.maxNotificationsPerHour, existing);
  const retryDelayMs = normalizeNotificationRetryDelay(input.retryDelayMs, existing);
  const maxAttempts = normalizeNotificationMaxAttempts(input.maxAttempts, existing);
  return {
    channel: input.channel,
    ...(input.target ? { target: input.target } : {}),
    ...(template ? { template } : {}),
    ...(deliveryMode === undefined ? {} : { deliveryMode }),
    ...(messageBatch ? { messageBatch } : {}),
    ...(quietHours ? { quietHours } : {}),
    ...(rateLimit ? { rateLimit } : {}),
    ...(retryDelayMs ? { retryDelayMs } : {}),
    ...(maxAttempts ? { maxAttempts } : {}),
  };
}

function normalizeNotificationBatch(
  input: { batchMode?: NotificationBatchMode; batchCount?: number; batchWindowMs?: number },
  existing?: NotificationConfig,
): NotificationConfig['messageBatch'] | undefined {
  if (input.batchMode === undefined && input.batchCount === undefined && input.batchWindowMs === undefined) return existing?.messageBatch;
  const mode = input.batchMode ?? existing?.messageBatch?.mode ?? 'immediate';
  if (mode === 'immediate') return undefined;
  if (mode === 'count') {
    const count = input.batchCount ?? existing?.messageBatch?.count ?? 3;
    if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error('notificationBatchCount must be an integer from 1 to 100');
    return { mode, count };
  }
  if (mode === 'time_window') {
    const windowMs = input.batchWindowMs ?? existing?.messageBatch?.windowMs ?? 10 * 60_000;
    if (!Number.isInteger(windowMs) || windowMs < 60_000 || windowMs > 24 * 60 * 60_000) {
      throw new Error('notificationBatchWindowMs must be an integer from 60000 to 86400000');
    }
    return { mode, windowMs };
  }
  throw new Error('notificationBatchMode must be immediate, count, or time_window');
}

function normalizeNotificationDeliveryMode(value: NotificationConfig['deliveryMode'] | undefined): NotificationConfig['deliveryMode'] | undefined {
  if (value === undefined || value === 'single') return undefined;
  if (value === 'split_blocks') return value;
  throw new Error('notificationDeliveryMode must be single or split_blocks');
}

function normalizeQuietHours(
  input: { quietHoursEnabled?: boolean; quietHoursStart?: string; quietHoursEnd?: string },
  existing?: NotificationConfig,
): NotificationConfig['quietHours'] | undefined {
  const hasInput = input.quietHoursEnabled !== undefined || input.quietHoursStart !== undefined || input.quietHoursEnd !== undefined;
  if (!hasInput) return existing?.quietHours;
  const enabled = input.quietHoursEnabled ?? existing?.quietHours?.enabled ?? false;
  const start = normalizeClock(input.quietHoursStart ?? existing?.quietHours?.start ?? '22:00', 'quietHoursStart');
  const end = normalizeClock(input.quietHoursEnd ?? existing?.quietHours?.end ?? '08:00', 'quietHoursEnd');
  if (!enabled) return undefined;
  return { enabled, start, end };
}

function normalizeNotificationRateLimit(
  maxPerHour: number | undefined,
  existing?: NotificationConfig,
): NotificationConfig['rateLimit'] | undefined {
  if (maxPerHour === undefined) return existing?.rateLimit;
  if (!Number.isInteger(maxPerHour) || maxPerHour < 0 || maxPerHour > 100) {
    throw new Error('maxNotificationsPerHour must be an integer from 0 to 100');
  }
  return maxPerHour === 0 ? undefined : { maxPerHour };
}

function normalizeNotificationRetryDelay(
  retryDelayMs: number | undefined,
  existing?: NotificationConfig,
): number | undefined {
  if (retryDelayMs === undefined) return existing?.retryDelayMs;
  if (!Number.isInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 24 * 60 * 60_000) {
    throw new Error('notificationRetryDelayMs must be an integer from 0 to 86400000');
  }
  return retryDelayMs === 0 ? undefined : retryDelayMs;
}

function normalizeNotificationMaxAttempts(
  value: number | undefined,
  existing?: NotificationConfig,
): number | undefined {
  if (value === undefined) return existing?.maxAttempts;
  if (!Number.isInteger(value) || value < 0 || value > 100) {
    throw new Error('notificationMaxAttempts must be an integer from 0 to 100');
  }
  return value === 0 ? undefined : value;
}

function normalizeClock(value: string, name: string): string {
  const trimmed = value.trim();
  if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(trimmed)) throw new Error(`${name} must use HH:mm format`);
  return trimmed;
}

function sanitizeDryRunCommands(sends: DryRunSend[]): Array<{ file: string; args: string[]; text: string }> {
  return sends.map((send) => ({
    file: send.file,
    args: maskCommandArgs(send.args.map((arg) => arg === send.text ? '[NOTIFICATION_TEXT]' : arg)),
    text: send.text,
  }));
}

function maskCommandArgs(args: string[]): string[] {
  return args.map((arg, index) => {
    const previous = args[index - 1];
    return previous === '--account' || previous === '--target' ? '[REDACTED]' : arg;
  });
}

function parseOptionalPositiveInteger(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error('WATCHTOWER_WEIXIN_TIMEOUT_MS must be a positive integer');
  return parsed;
}

function requireHttpUrl(value: string, name: string): void {
  if (!isHttpUrl(value)) throw new Error(`${name} must be an http/https URL`);
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function validateGithubTarget(target: string): void {
  const [kind, repoRef] = target.includes(':') ? target.split(/:(.+)/, 2) : ['releases', target];
  if (!['release', 'releases', 'issue', 'issues', 'pr', 'prs', 'pulls', 'pull_requests', 'action', 'actions', 'workflow', 'runs'].includes(kind.trim().toLocaleLowerCase())) {
    throw new Error('target for github must start with releases, issues, prs, or actions');
  }
  const normalized = normalizeGithubRepoRef(repoRef);
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(normalized)) {
    throw new Error('target for github must be owner/repo or releases:owner/repo, issues:owner/repo, prs:owner/repo, actions:owner/repo');
  }
}

function normalizeGithubRepoRef(value: string): string {
  const trimmed = value.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname !== 'github.com' && parsed.hostname !== 'www.github.com') return trimmed;
    const parts = parsed.pathname.split('/').filter(Boolean);
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : trimmed;
  } catch {
    return trimmed;
  }
}

function validateYoutubeTarget(target: string): void {
  if (target.startsWith('search:')) {
    if (!target.slice('search:'.length).trim()) throw new Error('target for youtube search is required');
    return;
  }
  if (!isYoutubeUrl(target)) throw new Error('target for youtube must be search:<query> or a youtube.com/youtu.be URL');
}

function isYoutubeUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    const hostname = parsed.hostname.toLocaleLowerCase();
    const isHost = hostname === 'youtu.be' || hostname === 'youtube.com' || hostname.endsWith('.youtube.com');
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && isHost;
  } catch {
    return false;
  }
}

function validateBilibiliTarget(target: string): void {
  const trimmed = target.trim();
  if (!trimmed) throw new Error('target for bilibili is required');
  if (trimmed === 'hot' || trimmed === 'ranking' || trimmed === 'rank') return;
  if (trimmed.startsWith('search:')) {
    if (!trimmed.slice('search:'.length).trim()) throw new Error('target for bilibili search is required');
    return;
  }
  if (trimmed.startsWith('video:')) {
    if (!/^BV[0-9A-Za-z]+$/.test(trimmed.slice('video:'.length).trim())) throw new Error('target for bilibili video must be a BV id');
    return;
  }
  if (/^BV[0-9A-Za-z]+$/.test(trimmed)) return;
  if (trimmed.startsWith('user-videos:') || trimmed.startsWith('user:')) {
    const uid = trimmed.slice(trimmed.indexOf(':') + 1).trim();
    if (!/^\d+$/.test(uid)) throw new Error('target for bilibili user videos must be a numeric UID');
    return;
  }
}

function validateXiaohongshuTarget(target: string): void {
  const trimmed = target.trim();
  if (!trimmed) throw new Error('target for xiaohongshu is required');
  if (trimmed === 'feed') return;
  if (trimmed.startsWith('search:') && !trimmed.slice('search:'.length).trim()) {
    throw new Error('target for xiaohongshu search is required');
  }
  if (trimmed.startsWith('user:') && !trimmed.slice('user:'.length).trim()) {
    throw new Error('target for xiaohongshu user is required');
  }
  if (trimmed.startsWith('topic:') && !trimmed.slice('topic:'.length).trim().replace(/^#+/, '')) {
    throw new Error('target for xiaohongshu topic is required');
  }
  if ((trimmed.startsWith('note:') || trimmed.startsWith('comments:')) && !/^[0-9a-f]{24}$/i.test(trimmed.split(/:(.+)/, 2)[1]?.trim() ?? '')) {
    throw new Error('target for xiaohongshu note/comments must use a clean 24-character note id');
  }
  if (trimmed.includes('xsec_token=')) {
    throw new Error('target for xiaohongshu must not store xsec_token URLs');
  }
}

function validateOpenCliSocialTarget(sourceType: string, target: string): void {
  const platform = sourceType.replace('agent-reach:', '');
  const allowed: Record<string, string[]> = {
    twitter: ['search', 'tweets', 'profile', 'trending', 'timeline', 'article', 'thread'],
    reddit: ['search', 'subreddit', 'hot', 'popular', 'frontpage', 'read', 'user-posts', 'user-comments'],
    facebook: ['search', 'profile', 'feed', 'groups', 'events', 'notifications'],
    instagram: ['search', 'user', 'profile', 'explore'],
    xueqiu: ['search', 'stock', 'hot', 'hot-stock', 'comments', 'kline', 'earnings-date'],
    douyin: ['search', 'user-videos', 'videos', 'profile', 'hashtag', 'activities', 'collections', 'stats'],
  };
  const trimmed = target.trim();
  if (!trimmed) throw new Error(`target for ${platform} is required`);
  const kind = trimmed.includes(':') ? trimmed.split(/:(.+)/, 2)[0].trim().toLocaleLowerCase() : trimmed;
  const defaultable = ['hot', 'popular', 'frontpage', 'feed', 'groups', 'events', 'notifications', 'explore', 'trending', 'timeline', 'hot-stock', 'activities', 'collections', 'videos', 'profile'];
  const effectiveKind = allowed[platform]?.includes(kind) ? kind : defaultable.includes(kind) ? kind : defaultSocialKind(platform);
  if (!allowed[platform]?.includes(effectiveKind)) throw new Error(`target for ${platform} must use one of: ${allowed[platform]?.join(', ')}`);
  if (trimmed.includes(':') && !trimmed.split(/:(.+)/, 2)[1].trim()) throw new Error(`target for ${platform} ${kind} value is required`);
}

function defaultSocialKind(platform: string): string {
  if (platform === 'twitter') return 'tweets';
  if (platform === 'reddit') return 'subreddit';
  if (platform === 'instagram') return 'user';
  if (platform === 'xueqiu') return 'search';
  if (platform === 'douyin') return 'search';
  return 'search';
}

function validateMarketplaceTarget(sourceType: string, target: string): void {
  requireHttpUrl(target, 'target');
  const platform = sourceType.replace('agent-reach:', '');
  const allowedHosts: Record<string, string[]> = {
    taobao: ['taobao.com', 'm.taobao.com', 'item.taobao.com', 'world.taobao.com'],
    tmall: ['tmall.com', 'detail.tmall.com', 'chaoshi.tmall.com'],
    weidian: ['weidian.com', 'k.weidian.com', 'weidian.cn'],
    'douyin-shop': ['douyin.com', 'www.douyin.com', 'haohuo.jinritemai.com', 'jinritemai.com'],
  };
  const parsed = new URL(target);
  const hostname = parsed.hostname.toLocaleLowerCase();
  if (!allowedHosts[platform]?.some((host) => hostname === host || hostname.endsWith(`.${host}`))) {
    throw new Error(`target for ${platform} must be a supported public page URL`);
  }
}
