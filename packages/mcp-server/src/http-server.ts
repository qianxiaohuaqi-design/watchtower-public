import { createReadStream, existsSync, watch } from 'node:fs';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { AuditLog } from './audit-log.js';
import { WatchtowerController, type CreateTaskInput, type FetchAiModelsInput, type OrganizePersonaInput, type SendNextNotificationInput, type TestAiModelInput, type TranslatePersonaInput, type UpdateTaskInput, type UpsertAiModelConfigInput, type UpsertAiReviewTaskInput } from './controller.js';
import { AsyncOperationQueue } from './operation-queue.js';
import { resolveDefaultDataDir, resolveWorkspaceRoot } from './paths.js';
import { PersonaStore, type AgentCoreFilesInput, type AgentPersonaFilesInput, type ImportCharacterCardInput, type UpsertPersonaInput } from './persona-store.js';
import { WatchtowerWorker } from './worker.js';
import type { CreateAnchorInput, CreateNoteInput, UpdateAnchorInput, UpdateNoteInput } from './knowledge/index.js';

const MAX_JSON_BODY_BYTES = 10_000_000;
const AUTH_LOGIN_LIMIT = 10;
const AUTH_LOGIN_WINDOW_MS = 15 * 60 * 1000;

export interface WatchtowerHttpServerOptions {
  dataDir?: string;
  backupRoot?: string;
  staticDir?: string;
  controller?: WatchtowerController;
  worker?: WatchtowerWorker;
  allowRealNotifications?: boolean;
  notificationEnv?: NodeJS.ProcessEnv;
  openClawWorkspaceDir?: string;
  authToken?: string;
  weixinNotificationsConfigured?: boolean;
  aiReviewerConfigured?: boolean;
  auditLog?: AuditLog;
  allowOpenClawPersonaSync?: boolean;
  allowedHosts?: string[];
  operationQueue?: AsyncOperationQueue;
}

export function createWatchtowerHttpServer(options: WatchtowerHttpServerOptions = {}): Server {
  const dataDir = options.dataDir ?? resolveDefaultDataDir();
  const runRegistry = new Set<string>();
  const operationQueue = options.operationQueue ?? new AsyncOperationQueue();
  const controller = options.controller ?? new WatchtowerController({
    dataDir,
    backupRoot: options.backupRoot,
    runRegistry,
    allowRealNotifications: options.allowRealNotifications,
    notificationEnv: options.notificationEnv,
  });
  const worker = options.worker ?? new WatchtowerWorker({ dataDir, runRegistry, operationQueue });
  const personaStore = new PersonaStore({
    dataDir,
    openClawWorkspaceDir: options.openClawWorkspaceDir,
    allowOpenClawSync: options.allowOpenClawPersonaSync ?? process.env.WATCHTOWER_ALLOW_OPENCLAW_PERSONA_SYNC === '1',
  });
  const auth = createAuth(options.authToken ?? process.env.WATCHTOWER_WEB_TOKEN);
  const auditLog = options.auditLog ?? new AuditLog({ dataDir });
  const authLoginLimiter = new FixedWindowRateLimiter(AUTH_LOGIN_LIMIT, AUTH_LOGIN_WINDOW_MS);
  const allowedHosts = normalizeAllowedHosts(options.allowedHosts ?? envList(process.env.WATCHTOWER_WEB_ALLOWED_HOSTS));
  const runtimeConfig = {
    dataDir,
    authRequired: auth.required,
    allowRealNotifications: options.allowRealNotifications === true,
    weixinNotificationsConfigured: options.weixinNotificationsConfigured === true,
    aiReviewerConfigured: options.aiReviewerConfigured === true,
    openClawPersonaSyncAllowed: options.allowOpenClawPersonaSync === true || process.env.WATCHTOWER_ALLOW_OPENCLAW_PERSONA_SYNC === '1',
    hostAllowlistEnabled: allowedHosts.size > 0,
  };
  const staticDir = options.staticDir ?? resolve(resolveWorkspaceRoot(), 'apps/web-admin');

  return createServer(async (request, response) => {
    try {
      await routeRequest({ request, response, controller, worker, personaStore, auth, auditLog, runtimeConfig, staticDir, allowedHosts, operationQueue, authLoginLimiter });
    } catch (error) {
      writeJson(response, statusForError(error), { error: messageForError(error) });
    }
  });
}

interface RouteContext {
  request: IncomingMessage;
  response: ServerResponse;
  controller: WatchtowerController;
  worker: WatchtowerWorker;
  personaStore: PersonaStore;
  auth: AuthConfig;
  auditLog: AuditLog;
  runtimeConfig: RuntimeConfigSummary;
  staticDir: string;
  allowedHosts: Set<string>;
  operationQueue: AsyncOperationQueue;
  authLoginLimiter: FixedWindowRateLimiter;
}

async function routeRequest(context: RouteContext): Promise<void> {
  const url = new URL(context.request.url ?? '/', 'http://127.0.0.1');
  const method = context.request.method ?? 'GET';

  if (!isAllowedRequestHost(context.request, context.allowedHosts)) {
    writeJson(context.response, 403, { error: 'Host is not allowed for Watchtower admin' });
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    await routeApi(context, method, url);
    return;
  }

  if (method !== 'GET' && method !== 'HEAD') {
    writeJson(context.response, 405, { error: 'Method not allowed' });
    return;
  }

  await serveStatic(context.response, context.staticDir, url.pathname, method === 'HEAD');
}

async function routeApi(context: RouteContext, method: string, url: URL): Promise<void> {
  if (isMutatingMethod(method) && !isAllowedMutatingBrowserRequest(context.request, context.auth)) {
    writeJson(context.response, 403, { error: '跨站请求被拒绝，请从 Watchtower 控制台页面重新操作' });
    return;
  }

  if (isMutatingMethod(method) && url.pathname !== '/api/worker/run-due') {
    await context.operationQueue.run(() => routeApiUnlocked(context, method, url));
    return;
  }
  await routeApiUnlocked(context, method, url);
}

async function routeApiUnlocked(context: RouteContext, method: string, url: URL): Promise<void> {
  const { controller, response } = context;
  const parts = url.pathname.split('/').filter(Boolean);

  if (method === 'GET' && url.pathname === '/api/auth/status') {
    const authenticated = !context.auth.required || isAuthenticated(context.request, context.auth);
    writeJson(response, 200, {
      required: context.auth.required,
      authenticated,
      csrfToken: context.auth.required && authenticated ? csrfTokenForAuth(context.auth) : undefined,
    });
    return;
  }

  if (method === 'POST' && url.pathname === '/api/auth/login') {
    if (!context.authLoginLimiter.allow(clientKey(context.request))) {
      await context.auditLog.record({ action: 'auth.login', ok: false, targetType: 'web', detail: { reason: 'rate_limited' } });
      writeJson(response, 429, { error: '登录尝试过多，请稍后再试' });
      return;
    }
    const input = await readJson<{ token?: string }>(context.request);
    if (!context.auth.required) {
      await context.auditLog.record({ action: 'auth.login', ok: true, targetType: 'web', detail: { required: false } });
      writeJson(response, 200, { authenticated: true, required: false });
      return;
    }
    if (!tokensEqual(input.token ?? '', context.auth.token)) {
      await context.auditLog.record({ action: 'auth.login', ok: false, targetType: 'web', detail: { reason: 'bad_token' } });
      writeJson(response, 401, { error: '登录令牌不正确' });
      return;
    }
    response.setHeader('set-cookie', cookieForToken(context.auth.token, isHttpsRequest(context.request)));
    await context.auditLog.record({ action: 'auth.login', ok: true, targetType: 'web', detail: { required: true } });
    writeJson(response, 200, { authenticated: true, required: true, csrfToken: csrfTokenForAuth(context.auth) });
    return;
  }

  if (context.auth.required && !isAuthenticated(context.request, context.auth)) {
    writeJson(response, 401, { error: '需要登录 Watchtower 控制台' });
    return;
  }

  if (process.env.WATCHTOWER_DEV === '1' && method === 'GET' && url.pathname === '/api/dev/live-reload') {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });
    response.write('data: connected\n\n');

    let debounceTimer: NodeJS.Timeout | undefined;
    const notifyReload = () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        try { response.write('data: reload\n\n'); } catch {}
      }, 150);
    };

    let watcher: import('node:fs').FSWatcher | undefined;
    try {
      watcher = watch(context.staticDir, { recursive: true }, notifyReload);
    } catch {}

    context.request.on('close', () => {
      clearTimeout(debounceTimer);
      try { watcher?.close(); } catch {}
    });
    return;
  }

  if (method === 'GET' && url.pathname === '/api/health') {
    writeJson(response, 200, { ok: true, service: 'watchtower-web', authRequired: context.auth.required, worker: context.worker.status() });
    return;
  }

  if (method === 'GET' && url.pathname === '/api/config') {
    writeJson(response, 200, { config: context.runtimeConfig });
    return;
  }

  if (method === 'GET' && url.pathname === '/api/audit') {
    const limit = Number(url.searchParams.get('limit') ?? '30');
    writeJson(response, 200, { entries: await context.auditLog.list(limit) });
    return;
  }

  if (method === 'POST' && url.pathname === '/api/audit/rollback') {
    const input = await readJson<{ auditId?: string }>(context.request);
    if (!input.auditId) {
      writeJson(response, 400, { error: '需要提供 auditId' });
      return;
    }
    const entry = await context.auditLog.getById(input.auditId);
    if (!entry || !entry.ok) {
      writeJson(response, 404, { error: '未找到可回退的操作记录' });
      return;
    }

    try {
      let rollbackSummary = '';

      if (entry.action === 'task.pause' && entry.targetId) {
        await controller.resumeTask(entry.targetId);
        rollbackSummary = `已将任务 ${entry.targetId} 重新恢复运行`;
      } else if (entry.action === 'task.resume' && entry.targetId) {
        await controller.pauseTask(entry.targetId);
        rollbackSummary = `已将任务 ${entry.targetId} 重新暂停`;
      } else if ((entry.action === 'task.update' || entry.action === 'task.delete') && entry.snapshot?.previousTask) {
        await controller.restoreTask(entry.snapshot.previousTask);
        rollbackSummary = `已将任务 ${entry.targetId} 还原为历史配置`;
      } else if ((entry.action === 'task.create' || entry.action === 'task.upsert') && entry.targetId) {
        await controller.pauseTask(entry.targetId);
        rollbackSummary = `已将新建任务 ${entry.targetId} 设为暂停状态`;
      } else if ((entry.action === 'ai_model_config.create' || entry.action === 'ai_model_config.update') && entry.snapshot?.previousConfig) {
        await controller.upsertAiModelConfig(entry.snapshot.previousConfig);
        rollbackSummary = `已将 API 配置 ${entry.targetId} 还原`;
      } else if (entry.action === 'ai_model_config.delete' && entry.snapshot?.previousConfig) {
        await controller.upsertAiModelConfig(entry.snapshot.previousConfig);
        rollbackSummary = `已恢复已删除的 API 配置 ${entry.targetId}`;
      } else if ((entry.action === 'ai_review_task.create' || entry.action === 'ai_review_task.update') && entry.snapshot?.previousReviewTask) {
        await controller.upsertAiReviewTask(entry.snapshot.previousReviewTask);
        rollbackSummary = `已将 AI 审核任务 ${entry.targetId} 还原`;
      } else if (entry.action === 'ai_review_task.delete' && entry.snapshot?.previousReviewTask) {
        await controller.upsertAiReviewTask(entry.snapshot.previousReviewTask);
        rollbackSummary = `已恢复已删除的 AI 审核任务 ${entry.targetId}`;
      } else {
        writeJson(response, 400, { error: `该操作（${entry.action}）暂不支持自动回退` });
        return;
      }

      await context.auditLog.record({
        action: 'audit.rollback',
        ok: true,
        targetType: entry.targetType,
        targetId: entry.targetId,
        detail: { originalAction: entry.action, originalAuditId: entry.id, summary: rollbackSummary },
      });

      writeJson(response, 200, { ok: true, message: rollbackSummary, entry });
      return;
    } catch (err: any) {
      writeJson(response, 500, { error: `回退失败: ${err.message || String(err)}` });
      return;
    }
  }

  // ===================== KNOWLEDGE NOTES APIS =====================
  if (method === 'GET' && url.pathname === '/api/notes') {
    const filter = {
      sourceType: url.searchParams.get('sourceType') || undefined,
      tag: url.searchParams.get('tag') || undefined,
      search: url.searchParams.get('search') || undefined,
      limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : undefined,
      offset: url.searchParams.get('offset') ? Number(url.searchParams.get('offset')) : undefined,
    };
    writeJson(response, 200, { notes: controller.listNotes(filter) });
    return;
  }

  if (method === 'POST' && url.pathname === '/api/notes') {
    const input = await readJson<CreateNoteInput>(context.request);
    const note = controller.createNote(input);
    await context.auditLog.record({
      action: 'note.create',
      ok: true,
      targetType: 'note',
      targetId: note.id,
      detail: { title: note.title, sourceType: note.sourceType },
    });
    writeJson(response, 201, { note });
    return;
  }

  const exportMatch = url.pathname.match(/^\/api\/notes\/([a-zA-Z0-9_-]+)\/export\.md$/);
  if (method === 'GET' && exportMatch) {
    const noteId = exportMatch[1];
    try {
      const markdown = controller.exportNoteMarkdown(noteId);
      response.writeHead(200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': `attachment; filename="note-${noteId}.md"`,
      });
      response.end(markdown);
      return;
    } catch (err: any) {
      writeJson(response, 404, { error: err.message });
      return;
    }
  }

  const aiAssistMatch = url.pathname.match(/^\/api\/notes\/([a-zA-Z0-9_-]+)\/ai-assist$/);
  if (method === 'POST' && aiAssistMatch) {
    const noteId = aiAssistMatch[1];
    const input = await readJson<{ action?: string; prompt?: string; content?: string }>(context.request);
    const note = await controller.assistNoteWithAi(noteId, input);
    writeJson(response, 200, { note });
    return;
  }

  const anchorItemMatch = url.pathname.match(/^\/api\/notes\/([a-zA-Z0-9_-]+)\/anchors\/([a-zA-Z0-9_-]+)$/);
  if (anchorItemMatch) {
    const anchorId = anchorItemMatch[2];
    if (method === 'PUT') {
      const patch = await readJson<UpdateAnchorInput>(context.request);
      const anchor = controller.updateNoteAnchor(anchorId, patch);
      if (!anchor) {
        writeJson(response, 404, { error: `Anchor not found: ${anchorId}` });
        return;
      }
      writeJson(response, 200, { anchor });
      return;
    }
    if (method === 'DELETE') {
      const ok = controller.deleteNoteAnchor(anchorId);
      writeJson(response, 200, { ok });
      return;
    }
  }

  const anchorListMatch = url.pathname.match(/^\/api\/notes\/([a-zA-Z0-9_-]+)\/anchors$/);
  if (anchorListMatch) {
    const noteId = anchorListMatch[1];
    if (method === 'POST') {
      const input = await readJson<CreateAnchorInput>(context.request);
      const anchor = controller.addNoteAnchor(noteId, input);
      writeJson(response, 201, { anchor });
      return;
    }
  }

  const noteMatch = url.pathname.match(/^\/api\/notes\/([a-zA-Z0-9_-]+)$/);
  if (noteMatch) {
    const noteId = noteMatch[1];
    if (method === 'GET') {
      const data = controller.getNote(noteId);
      if (!data) {
        writeJson(response, 404, { error: `Note not found: ${noteId}` });
        return;
      }
      writeJson(response, 200, data);
      return;
    }
    if (method === 'PUT') {
      const patch = await readJson<UpdateNoteInput>(context.request);
      const note = controller.updateNote(noteId, patch);
      if (!note) {
        writeJson(response, 404, { error: `Note not found: ${noteId}` });
        return;
      }
      writeJson(response, 200, { note });
      return;
    }
    if (method === 'DELETE') {
      const ok = controller.deleteNote(noteId);
      await context.auditLog.record({
        action: 'note.delete',
        ok,
        targetType: 'note',
        targetId: noteId,
      });
      writeJson(response, 200, { ok });
      return;
    }
  }

  if (method === 'GET' && url.pathname === '/api/sources') {
    writeJson(response, 200, { sources: controller.supportedSources() });
    return;
  }

  if (method === 'GET' && url.pathname === '/api/tasks') {
    writeJson(response, 200, { tasks: await controller.listTasks() });
    return;
  }

  if (method === 'POST' && url.pathname === '/api/tasks') {
    const input = await readJson<CreateTaskInput>(context.request);
    const result = await controller.createTask(input);
    await context.auditLog.record({
      action: result.created ? 'task.create' : 'task.upsert',
      ok: true,
      targetType: 'task',
      targetId: result.task.id,
      detail: { sourceType: result.task.source.type, notificationChannel: result.task.notification.channel, aiReview: result.task.ai.review?.enabled === true },
      snapshot: { createdTask: result.task },
    });
    writeJson(response, 201, result);
    return;
  }

  if (method === 'GET' && url.pathname === '/api/status') {
    writeJson(response, 200, await controller.status(url.searchParams.get('taskId') ?? undefined));
    return;
  }

  if (method === 'POST' && url.pathname === '/api/worker/run-due') {
    const summary = await context.worker.runDueOnce();
    await context.auditLog.record({
      action: 'worker.run_due',
      ok: true,
      targetType: 'worker',
      detail: {
        dueTaskCount: summary.dueTaskCount,
        skippedTaskCount: summary.skippedTaskCount,
        reviewed: summary.review?.reviewed ?? 0,
        reviewDeferred: summary.review?.deferred ?? 0,
        reviewFailures: summary.review?.failures ?? 0,
        reviewDelivered: summary.review?.delivered ?? 0,
        reviewDeliveryFailures: summary.review?.deliveryFailures ?? 0,
      },
    });
    writeJson(response, 200, { summary });
    return;
  }

  if (method === 'POST' && url.pathname === '/api/review/run') {
    const input = await readJson<{ taskIds?: string[] }>(context.request);
    const result = await controller.reviewPendingOutbox(input.taskIds);
    await context.auditLog.record({
      action: 'review.run',
      ok: true,
      targetType: 'review',
      detail: {
        taskCount: input.taskIds?.length ?? 0,
        reviewed: result.reviewed,
        reviewDeferred: result.deferred,
        approved: result.approved,
        rejected: result.rejected,
        reviewFailures: result.failures,
        reviewDelivered: result.delivered,
        reviewDeliveryFailures: result.deliveryFailures,
      },
    });
    writeJson(response, 200, { result });
    return;
  }

  if (method === 'GET' && url.pathname === '/api/ai-review-tasks') {
    writeJson(response, 200, await controller.listAiReviewTasks());
    return;
  }

  if (method === 'GET' && url.pathname === '/api/ai-model-configs') {
    writeJson(response, 200, await controller.listAiModelConfigs());
    return;
  }

  if (method === 'POST' && url.pathname === '/api/ai-model-configs') {
    const input = await readJson<UpsertAiModelConfigInput>(context.request);
    const result = await controller.upsertAiModelConfig(input);
    await context.auditLog.record({
      action: result.created ? 'ai_model_config.create' : 'ai_model_config.update',
      ok: true,
      targetType: 'review',
      targetId: result.modelConfig.id,
      detail: { provider: result.modelConfig.provider, modelCount: result.modelConfig.models.length },
    });
    writeJson(response, 200, result);
    return;
  }

  if (method === 'POST' && url.pathname === '/api/ai-model-configs/fetch-models') {
    const input = await readJson<FetchAiModelsInput>(context.request);
    const result = await controller.fetchAiModels(input);
    await context.auditLog.record({
      action: 'ai_model_config.fetch_models',
      ok: true,
      targetType: 'review',
      detail: { provider: result.provider, modelCount: result.count },
    });
    writeJson(response, 200, result);
    return;
  }

  if (method === 'POST' && url.pathname === '/api/ai-model-configs/test-model') {
    const input = await readJson<TestAiModelInput>(context.request);
    const result = await controller.testAiModel(input);
    await context.auditLog.record({
      action: 'ai_model_config.test_model',
      ok: true,
      targetType: 'review',
      detail: { provider: result.provider, model: result.model, durationMs: result.durationMs },
    });
    writeJson(response, 200, result);
    return;
  }

  if (parts[0] === 'api' && parts[1] === 'ai-model-configs' && parts[2]) {
    const modelConfigId = decodeURIComponent(parts[2]);
    if (method === 'POST' && parts[3] === 'delete') {
      const input = await readJson<{ confirmDelete?: boolean }>(context.request);
      const result = await controller.deleteAiModelConfig({ id: modelConfigId, confirmDelete: input.confirmDelete === true });
      await context.auditLog.record({ action: 'ai_model_config.delete', ok: true, targetType: 'review', targetId: modelConfigId });
      writeJson(response, 200, result);
      return;
    }
  }

  if (method === 'POST' && url.pathname === '/api/ai-review-tasks') {
    const input = await readJson<UpsertAiReviewTaskInput>(context.request);
    const result = await controller.upsertAiReviewTask(input);
    await context.auditLog.record({
      action: result.created ? 'ai_review_task.create' : 'ai_review_task.update',
      ok: true,
      targetType: 'review',
      targetId: result.reviewTask.id,
      detail: { taskCount: result.reviewTask.taskIds.length, provider: result.reviewTask.provider },
    });
    writeJson(response, 200, result);
    return;
  }

  if (parts[0] === 'api' && parts[1] === 'ai-review-tasks' && parts[2]) {
    const reviewTaskId = decodeURIComponent(parts[2]);
    if (method === 'POST' && parts[3] === 'run') {
      const result = await controller.runAiReviewTask(reviewTaskId);
      await context.auditLog.record({
        action: 'ai_review_task.run',
        ok: result.result.failures === 0,
        targetType: 'review',
        targetId: reviewTaskId,
        detail: { reviewed: result.result.reviewed, approved: result.result.approved, rejected: result.result.rejected },
      });
      writeJson(response, 200, result);
      return;
    }
    if (method === 'POST' && parts[3] === 'delete') {
      const input = await readJson<{ confirmDelete?: boolean }>(context.request);
      const result = await controller.deleteAiReviewTask({ id: reviewTaskId, confirmDelete: input.confirmDelete === true });
      await context.auditLog.record({ action: 'ai_review_task.delete', ok: true, targetType: 'review', targetId: reviewTaskId });
      writeJson(response, 200, result);
      return;
    }
  }

  if (method === 'POST' && url.pathname === '/api/backup') {
    const result = await controller.backupData();
    await context.auditLog.record({ action: 'data.backup', ok: true, targetType: 'data', detail: { copied: result.copied } });
    writeJson(response, 200, { result });
    return;
  }

  if (method === 'POST' && url.pathname === '/api/restore') {
    const input = await readJson<{ backupDir?: string; confirmRestore?: boolean }>(context.request);
    const result = await controller.restoreData({
      backupDir: String(input.backupDir || ''),
      confirmRestore: input.confirmRestore === true,
    });
    await context.auditLog.record({ action: 'data.restore', ok: true, targetType: 'data', detail: { backedUpCurrentData: Boolean(result.preRestoreBackupDir) } });
    writeJson(response, 200, { result });
    return;
  }

  if (method === 'GET' && url.pathname === '/api/personas') {
    writeJson(response, 200, await context.personaStore.list());
    return;
  }

  if (method === 'POST' && url.pathname === '/api/personas') {
    const input = await readJson<UpsertPersonaInput>(context.request);
    const result = await context.personaStore.upsert(input);
    await context.auditLog.record({ action: result.created ? 'persona.create' : 'persona.update', ok: true, targetType: 'persona', targetId: result.persona.id });
    writeJson(response, 200, result);
    return;
  }

  if (method === 'POST' && url.pathname === '/api/personas/import-card') {
    const input = await readJson<ImportCharacterCardInput>(context.request);
    const result = await context.personaStore.importCharacterCard(input);
    await context.auditLog.record({ action: result.created ? 'persona.import_card' : 'persona.import_card_update', ok: true, targetType: 'persona', targetId: result.persona.id });
    writeJson(response, 200, result);
    return;
  }

  if (method === 'POST' && url.pathname === '/api/personas/render-card') {
    const input = await readJson<ImportCharacterCardInput>(context.request);
    writeJson(response, 200, context.personaStore.renderCharacterCard(input));
    return;
  }

  if (method === 'POST' && url.pathname === '/api/personas/organize-card') {
    const input = await readJson<OrganizePersonaInput>(context.request);
    const result = await controller.organizePersona(input);
    await context.auditLog.record({ action: 'persona.organize_card', ok: true, targetType: 'persona', detail: { modelConfigId: result.modelConfigId, model: result.model, durationMs: result.durationMs } });
    writeJson(response, 200, result);
    return;
  }

  if (method === 'POST' && url.pathname === '/api/personas/translate') {
    const input = await readJson<TranslatePersonaInput>(context.request);
    const result = await controller.translatePersona(input);
    await context.auditLog.record({ action: 'persona.translate', ok: true, targetType: 'persona', detail: { modelConfigId: result.modelConfigId, model: result.model, targetLanguage: result.targetLanguage, targetFile: result.targetFile, durationMs: result.durationMs } });
    writeJson(response, 200, result);
    return;
  }

  if (method === 'GET' && url.pathname === '/api/openclaw/agents') {
    writeJson(response, 200, await context.personaStore.listAgents());
    return;
  }

  if (parts[0] === 'api' && parts[1] === 'openclaw' && parts[2] === 'agents' && parts[3]) {
    const agentId = decodeURIComponent(parts[3]);
    const action = parts[4];

    if (method === 'GET' && action === 'persona-files') {
      writeJson(response, 200, await context.personaStore.readAgentFiles(agentId));
      return;
    }

    if (method === 'POST' && action === 'persona-files-preview') {
      const input = await readJson<Omit<AgentCoreFilesInput, 'agentId'>>(context.request);
      writeJson(response, 200, await context.personaStore.previewWriteAgentFiles({ ...input, agentId }));
      return;
    }

    if (method === 'POST' && action === 'persona-files') {
      const input = await readJson<Omit<AgentPersonaFilesInput, 'agentId'> & Omit<AgentCoreFilesInput, 'agentId'> & { saveSnapshot?: boolean }>(context.request);
      if (input.saveSnapshot === false) {
        const result = await context.personaStore.writeAgentFiles({ ...input, agentId });
        await context.auditLog.record({ action: 'persona.save_agent_files', ok: true, targetType: 'agent', targetId: agentId, detail: { agentId, files: result.files.map((file) => file.fileName).join(','), backedUp: result.files.some((file) => Boolean(file.backupPath)), saveSnapshot: false } });
        writeJson(response, 200, result);
        return;
      }
      const result = await context.personaStore.saveAgentFiles({ ...input, agentId, name: input.name || `${agentId} 当前人设` });
      await context.auditLog.record({ action: 'persona.save_agent_files', ok: true, targetType: 'persona', targetId: result.persona.id, detail: { agentId, files: result.files.map((file) => file.fileName).join(','), backedUp: result.files.some((file) => Boolean(file.backupPath)), saveSnapshot: true } });
      writeJson(response, 200, result);
      return;
    }
  }

  if (parts[0] === 'api' && parts[1] === 'personas' && parts[2]) {
    const personaId = decodeURIComponent(parts[2]);
    const action = parts[3];

    if (method === 'POST' && action === 'activate') {
      const result = await context.personaStore.activate(personaId);
      await context.auditLog.record({ action: 'persona.activate', ok: true, targetType: 'persona', targetId: result.activePersonaId });
      writeJson(response, 200, result);
      return;
    }

    if (method === 'GET' && action === 'export-soul') {
      const result = await context.personaStore.exportSoul(personaId);
      await context.auditLog.record({ action: 'persona.export_soul', ok: true, targetType: 'persona', targetId: result.persona.id });
      writeJson(response, 200, result);
      return;
    }

    if (method === 'GET' && action === 'export-files') {
      const result = await context.personaStore.exportFiles(personaId);
      await context.auditLog.record({ action: 'persona.export_files', ok: true, targetType: 'persona', targetId: result.persona.id });
      writeJson(response, 200, result);
      return;
    }

    if (method === 'GET' && action === 'history') {
      writeJson(response, 200, await context.personaStore.history(personaId));
      return;
    }

    if (method === 'POST' && action === 'rollback') {
      const input = await readJson<{ revisionId?: string; confirmRollback?: boolean }>(context.request);
      const result = await context.personaStore.rollback(personaId, input.revisionId || '', input.confirmRollback === true);
      await context.auditLog.record({ action: 'persona.rollback', ok: true, targetType: 'persona', targetId: result.persona.id, detail: { revisionId: result.restoredRevisionId } });
      writeJson(response, 200, result);
      return;
    }

    if (method === 'POST' && action === 'sync-openclaw-soul') {
      const input = await readJson<{ confirmSync?: boolean }>(context.request);
      const result = await context.personaStore.syncOpenClawSoul(personaId, input.confirmSync === true);
      await context.auditLog.record({ action: 'persona.sync_openclaw_soul', ok: true, targetType: 'persona', targetId: result.persona.id, detail: { backedUp: Boolean(result.backupPath) } });
      writeJson(response, 200, result);
      return;
    }

    if (method === 'POST' && action === 'sync-openclaw-files') {
      const input = await readJson<{ confirmSync?: boolean }>(context.request);
      const result = await context.personaStore.syncOpenClawFiles(personaId, input.confirmSync === true);
      await context.auditLog.record({ action: 'persona.sync_openclaw_files', ok: true, targetType: 'persona', targetId: result.persona.id, detail: { files: result.files.map((file) => file.fileName).join(','), backedUp: result.files.some((file) => Boolean(file.backupPath)) } });
      writeJson(response, 200, result);
      return;
    }

    if (method === 'POST' && action === 'apply-to-agent') {
      const input = await readJson<{ agentId?: string; confirmSync?: boolean; files?: string[] }>(context.request);
      const result = await context.personaStore.applyToAgent(personaId, input.agentId || '', input.confirmSync === true, input.files);
      await context.auditLog.record({ action: 'persona.apply_to_agent', ok: true, targetType: 'persona', targetId: result.persona.id, detail: { agentId: result.agent.id, files: result.files.map((file) => file.fileName).join(','), backedUp: result.files.some((file) => Boolean(file.backupPath)) } });
      writeJson(response, 200, result);
      return;
    }

    if (method === 'POST' && action === 'preview-apply-to-agent') {
      const input = await readJson<{ agentId?: string; files?: string[] }>(context.request);
      writeJson(response, 200, await context.personaStore.previewApplyToAgent(personaId, input.agentId || '', input.files));
      return;
    }

    if (method === 'POST' && action === 'delete') {
      const input = await readJson<{ confirmDelete?: boolean }>(context.request);
      if (input.confirmDelete !== true) throw new Error('confirmDelete must be true');
      const result = await context.personaStore.delete(personaId);
      await context.auditLog.record({ action: 'persona.delete', ok: true, targetType: 'persona', targetId: result.personaId });
      writeJson(response, 200, result);
      return;
    }
  }

  if (parts[0] === 'api' && parts[1] === 'tasks' && parts[2]) {
    const taskId = decodeURIComponent(parts[2]);
    const action = parts[3];

    if (method === 'PATCH' && !action) {
      const patch = await readJson<Omit<UpdateTaskInput, 'taskId'>>(context.request);
      const existingTasks = await controller.listTasks();
      const previousTask = existingTasks.find((t) => t.id === taskId);
      const task = await controller.updateTask({ ...patch, taskId });
      await context.auditLog.record({
        action: 'task.update',
        ok: true,
        targetType: 'task',
        targetId: task.id,
        snapshot: previousTask ? { previousTask } : undefined,
      });
      writeJson(response, 200, { task });
      return;
    }

    if (method === 'POST' && action === 'pause') {
      const existingTasks = await controller.listTasks();
      const previousTask = existingTasks.find((t) => t.id === taskId);
      const task = await controller.pauseTask(taskId);
      await context.auditLog.record({
        action: 'task.pause',
        ok: true,
        targetType: 'task',
        targetId: task.id,
        snapshot: previousTask ? { previousTask } : undefined,
      });
      writeJson(response, 200, { task });
      return;
    }

    if (method === 'POST' && action === 'resume') {
      const existingTasks = await controller.listTasks();
      const previousTask = existingTasks.find((t) => t.id === taskId);
      const task = await controller.resumeTask(taskId);
      await context.auditLog.record({
        action: 'task.resume',
        ok: true,
        targetType: 'task',
        targetId: task.id,
        snapshot: previousTask ? { previousTask } : undefined,
      });
      writeJson(response, 200, { task });
      return;
    }

    if (method === 'POST' && action === 'clear-outbox') {
      const input = await readJson<{ confirmClear?: boolean }>(context.request);
      const result = await controller.clearTaskOutbox({ taskId, confirmClear: input.confirmClear === true });
      await context.auditLog.record({ action: 'task.clear_outbox', ok: true, targetType: 'task', targetId: taskId, detail: { cleared: result.cleared } });
      writeJson(response, 200, result);
      return;
    }

    if (method === 'POST' && action === 'delete') {
      const input = await readJson<{ confirmDelete?: boolean }>(context.request);
      const existingTasks = await controller.listTasks();
      const previousTask = existingTasks.find((t) => t.id === taskId);
      const result = await controller.deleteTask({ taskId, confirmDelete: input.confirmDelete === true });
      await context.auditLog.record({
        action: 'task.delete',
        ok: true,
        targetType: 'task',
        targetId: taskId,
        detail: { stateDeleted: result.stateDeleted },
        snapshot: previousTask ? { previousTask } : undefined,
      });
      writeJson(response, 200, result);
      return;
    }

    if (method === 'POST' && action === 'run') {
      const result = await controller.runOnce(taskId);
      await context.auditLog.record({ action: 'task.run_once', ok: result.status !== 'error', targetType: 'task', targetId: taskId, detail: { status: result.status, fetched: result.fetched, queued: result.queued, delivered: result.delivered } });
      writeJson(response, 200, { result });
      return;
    }

    if (method === 'GET' && action === 'events') {
      const limit = Number(url.searchParams.get('limit') ?? '10');
      writeJson(response, 200, await controller.recentEvents(taskId, limit));
      return;
    }

    if (method === 'GET' && action === 'runs') {
      const limit = Number(url.searchParams.get('limit') ?? '10');
      writeJson(response, 200, await controller.recentRuns(taskId, limit));
      return;
    }

    if (method === 'GET' && action === 'notifications-history') {
      const limit = Number(url.searchParams.get('limit') ?? '50');
      writeJson(response, 200, await controller.notificationHistory(taskId, limit));
      return;
    }

    if (action === 'notifications') {
      const notificationAction = parts[4];

      if (method === 'GET' && notificationAction === 'preview-next') {
        writeJson(response, 200, await controller.previewNextNotification(taskId));
        return;
      }

      if (method === 'POST' && notificationAction === 'send-next') {
        const input = await readJson<SendNextNotificationInput>(context.request);
        const result = await controller.sendNextNotification(taskId, input);
        await context.auditLog.record({ action: 'notification.send_next', ok: result.sent === true, targetType: 'task', targetId: taskId, detail: { reason: result.reason, dryRun: result.dryRun === true, blocked: result.blocked === true } });
        writeJson(response, 200, result);
        return;
      }
    }
  }

  writeJson(response, 404, { error: 'Not found' });
}

async function serveStatic(response: ServerResponse, staticDir: string, pathname: string, headOnly: boolean): Promise<void> {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const filePath = resolve(staticDir, `.${normalize(safePath)}`);
  const root = resolve(staticDir);

  if (filePath !== root && !filePath.startsWith(`${root}${sep}`)) {
    writeJson(response, 403, { error: 'Forbidden' });
    return;
  }

  let finalPath = filePath;
  let fileStat = await stat(finalPath).catch(() => undefined);

  if (fileStat?.isDirectory()) {
    finalPath = join(filePath, 'index.html');
    fileStat = await stat(finalPath).catch(() => undefined);
  }

  if (!fileStat?.isFile()) {
    finalPath = join(root, 'index.html');
    fileStat = await stat(finalPath).catch(() => undefined);
  }

  if (!fileStat?.isFile()) {
    writeJson(response, 404, { error: 'Not found' });
    return;
  }

  response.writeHead(200, { 'content-type': contentType(finalPath), 'content-length': fileStat.size });
  if (!headOnly) createReadStream(finalPath).pipe(response);
  else response.end();
}

async function readJson<T>(request: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_JSON_BODY_BYTES) throw new Error('Request body too large');
    chunks.push(buffer);
  }
  const body = Buffer.concat(chunks).toString('utf8').trim();
  return (body ? JSON.parse(body) : {}) as T;
}

function writeJson(response: ServerResponse, statusCode: number, value: unknown): void {
  response.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value, null, 2));
}

function statusForError(error: unknown): number {
  const message = messageForError(error);
  if (message.includes('not found') || message.includes('Not found')) return 404;
  if (message.includes('disabled') || message.includes('Forbidden')) return 403;
  if (message.includes('required') || message.includes('must be') || message.includes('Expected')) return 400;
  return 500;
}

function messageForError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function contentType(filePath: string): string {
  switch (extname(filePath)) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.js':
      return 'text/javascript; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.ico':
      return 'image/x-icon';
    default:
      return 'application/octet-stream';
  }
}

function isMutatingMethod(method: string): boolean {
  return method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
}

function isSameOriginBrowserRequest(request: IncomingMessage): boolean {
  const sourceOrigin = request.headers.origin ?? originFromReferer(request.headers.referer);
  if (!sourceOrigin) return !hasSessionCookie(request);

  const host = request.headers.host;
  if (!host) return false;

  const forwardedProto = Array.isArray(request.headers['x-forwarded-proto'])
    ? request.headers['x-forwarded-proto'][0]
    : request.headers['x-forwarded-proto'];
  const proto = (forwardedProto?.split(',')[0].trim() || 'http').toLowerCase();
  return normalizeOrigin(sourceOrigin) === normalizeOrigin(`${proto}://${host}`);
}

function isAllowedMutatingBrowserRequest(request: IncomingMessage, auth: AuthConfig): boolean {
  if (!isSameOriginBrowserRequest(request)) return false;
  if (!auth.required || !hasSessionCookie(request)) return true;
  const token = firstHeaderValue(request.headers['x-watchtower-csrf']);
  return tokensEqual(token ?? '', csrfTokenForAuth(auth));
}

function isHttpsRequest(request: IncomingMessage): boolean {
  const forwardedProto = firstHeaderValue(request.headers['x-forwarded-proto']);
  return (forwardedProto?.split(',')[0].trim().toLowerCase() || 'http') === 'https';
}

function isAllowedRequestHost(request: IncomingMessage, allowedHosts: Set<string>): boolean {
  if (allowedHosts.size === 0) return true;
  const normalized = normalizeHostName(request.headers.host);
  return Boolean(normalized && allowedHosts.has(normalized));
}

function normalizeAllowedHosts(hosts: string[]): Set<string> {
  return new Set(hosts.flatMap((host) => {
    const normalized = normalizeHostName(host);
    return normalized ? [normalized] : [];
  }));
}

function envList(value: string | undefined): string[] {
  return (value ?? '').split(',').map((item) => item.trim()).filter(Boolean);
}

function normalizeHostName(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const parsed = new URL(`http://${value}`);
    return parsed.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');
  } catch {
    return undefined;
  }
}

function originFromReferer(referer?: string): string | undefined {
  if (!referer) return undefined;
  try {
    return new URL(referer).origin;
  } catch {
    return 'invalid-referer';
  }
}

function normalizeOrigin(origin: string): string {
  try {
    const parsed = new URL(origin);
    const port = parsed.port ? `:${parsed.port}` : '';
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${port}`;
  } catch {
    return origin.trim().toLowerCase();
  }
}

interface AuthConfig {
  required: boolean;
  token: string;
}

interface RuntimeConfigSummary {
  dataDir: string;
  authRequired: boolean;
  allowRealNotifications: boolean;
  weixinNotificationsConfigured: boolean;
  aiReviewerConfigured: boolean;
  openClawPersonaSyncAllowed: boolean;
  hostAllowlistEnabled: boolean;
}

function createAuth(token?: string): AuthConfig {
  const normalized = token?.trim() ?? '';
  return { required: Boolean(normalized), token: normalized };
}

function isAuthenticated(request: IncomingMessage, auth: AuthConfig): boolean {
  if (!auth.required) return true;
  const authorization = request.headers.authorization;
  if (authorization?.startsWith('Bearer ') && tokensEqual(authorization.slice('Bearer '.length), auth.token)) return true;
  const cookies = parseCookies(request.headers.cookie);
  return tokensEqual(cookies.watchtower_session ?? '', auth.token);
}

function parseCookies(header?: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const [name, ...valueParts] = part.trim().split('=');
    if (!name) continue;
    result[name] = decodeURIComponent(valueParts.join('=') || '');
  }
  return result;
}

function hasSessionCookie(request: IncomingMessage): boolean {
  return Boolean(parseCookies(request.headers.cookie).watchtower_session);
}

function cookieForToken(token: string, secure: boolean): string {
  const encoded = encodeURIComponent(token);
  return `watchtower_session=${encoded}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure ? '; Secure' : ''}`;
}

function tokensEqual(actual: string, expected: string): boolean {
  const actualBuffer = Buffer.from(actual);
  const expectedBuffer = Buffer.from(expected);
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
}

function csrfTokenForAuth(auth: AuthConfig): string {
  return createHmac('sha256', auth.token).update('watchtower-csrf-v1').digest('hex');
}

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function clientKey(request: IncomingMessage): string {
  const forwardedFor = firstHeaderValue(request.headers['x-forwarded-for']);
  const forwardedClient = forwardedFor?.split(',')[0]?.trim();
  return forwardedClient || request.socket.remoteAddress || 'unknown';
}

class FixedWindowRateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  allow(key: string): boolean {
    const now = this.now();
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    if (bucket.count >= this.limit) return false;
    bucket.count += 1;
    return true;
  }
}
