import { createInterface } from 'node:readline';
import { stdin, stdout } from 'node:process';
import { WatchtowerController, type CreateTaskInput, type UpdateTaskInput } from './controller.js';
import { PersonaStore, type ImportCharacterCardInput, type UpsertPersonaInput } from './persona-store.js';

type JsonRpcId = string | number | null;

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: unknown;
}

interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolCallServices {
  personaStore?: PersonaStore;
}

export function toolDefinitions(): ToolDefinition[] {
  return [
    {
      name: 'monitor_create',
      description: 'Create or upsert a Watchtower monitor task. The first run only establishes baseline.',
      inputSchema: objectSchema({
        sourceType: stringSchema('Platform/source alias: xiaohongshu, bilibili, rss, web, or v2ex.'),
        target: optionalStringSchema('Legacy single target. Prefer monitors for new multi-target tasks.'),
        monitors: optionalMonitorsSchema(),
        name: optionalStringSchema('Human readable task name.'),
        profile: optionalEnumSchema(['test', 'production']),
        keywords: optionalStringArraySchema('Keywords to match. Empty means notify on every new item after baseline.'),
        intervalMs: optionalNumberSchema('Polling interval in milliseconds. Minimum 60000.'),
        aiStrategy: optionalEnumSchema(['rules_only', 'ai_on_suspect', 'ai_on_new_item']),
        aiReviewEnabled: optionalBooleanSchema(),
        aiReviewInstructions: optionalStringSchema('Optional review prompt for the batch AI reviewer.'),
        aiReviewIntervalMs: optionalNumberSchema('Batch AI review interval in milliseconds. Minimum 60000.'),
        aiReviewMaxItemsPerRun: optionalNumberSchema('Maximum items this task may send to one batch AI review run. Use 0 or omit for no limit.'),
        aiReviewMaxItemsPerDay: optionalNumberSchema('Maximum items this task may send to AI review per UTC day. Use 0 or omit for no limit.'),
        aiReviewMaxItemsPerMonth: optionalNumberSchema('Maximum items this task may send to AI review per UTC month. Use 0 or omit for no limit.'),
        aiReviewMode: optionalEnumSchema(['strict', 'balanced', 'loose']),
        aiReviewOnError: optionalEnumSchema(['hold', 'send_by_rules']),
        enabled: optionalBooleanSchema(),
        notificationChannel: optionalStringSchema('Notification channel. Use noop for monitoring without real notifications.'),
        notificationTarget: optionalStringSchema('Optional notification target id. Do not guess this value.'),
        notificationTemplate: optionalStringSchema('Optional notification message template. Supported placeholders include {title}, {source}, {author}, {url}, {reason}, {publishedDate}.'),
        notificationDeliveryMode: optionalEnumSchema(['single', 'split_blocks']),
        quietHoursEnabled: optionalBooleanSchema(),
        quietHoursStart: optionalStringSchema('Quiet hours start time in HH:mm, for example 22:00.'),
        quietHoursEnd: optionalStringSchema('Quiet hours end time in HH:mm, for example 08:00.'),
        maxNotificationsPerHour: optionalNumberSchema('Maximum notifications per task per hour. Use 0 or omit for no limit.'),
        notificationRetryDelayMs: optionalNumberSchema('Delay before retrying failed notifications, in milliseconds. Use 0 or omit for immediate retry.'),
        notificationMaxAttempts: optionalNumberSchema('Maximum send attempts for one notification. Use 0 or omit for no limit.'),
      }, ['sourceType']),
    },
    {
      name: 'monitor_list',
      description: 'List Watchtower monitor tasks with baseline/outbox status.',
      inputSchema: objectSchema({}),
    },
    {
      name: 'monitor_status',
      description: 'Show status for all tasks or one task.',
      inputSchema: objectSchema({ taskId: optionalStringSchema('Task id.') }),
    },
    {
      name: 'monitor_update',
      description: 'Update task name, enabled flag, keywords, interval, AI strategy, or notification metadata.',
      inputSchema: objectSchema({
        taskId: stringSchema('Task id.'),
        name: optionalStringSchema('New task name.'),
        enabled: optionalBooleanSchema(),
        profile: optionalEnumSchema(['test', 'production']),
        keywords: optionalStringArraySchema('Replacement keywords.'),
        intervalMs: optionalNumberSchema('Polling interval in milliseconds. Minimum 60000.'),
        monitors: optionalMonitorsSchema(),
        aiStrategy: optionalEnumSchema(['rules_only', 'ai_on_suspect', 'ai_on_new_item']),
        aiReviewEnabled: optionalBooleanSchema(),
        aiReviewInstructions: optionalStringSchema('Optional review prompt for the batch AI reviewer.'),
        aiReviewIntervalMs: optionalNumberSchema('Batch AI review interval in milliseconds. Minimum 60000.'),
        aiReviewMaxItemsPerRun: optionalNumberSchema('Maximum items this task may send to one batch AI review run. Use 0 or omit for no limit.'),
        aiReviewMaxItemsPerDay: optionalNumberSchema('Maximum items this task may send to AI review per UTC day. Use 0 or omit for no limit.'),
        aiReviewMaxItemsPerMonth: optionalNumberSchema('Maximum items this task may send to AI review per UTC month. Use 0 or omit for no limit.'),
        aiReviewMode: optionalEnumSchema(['strict', 'balanced', 'loose']),
        aiReviewOnError: optionalEnumSchema(['hold', 'send_by_rules']),
        notificationChannel: optionalStringSchema('Notification channel. Use noop for monitoring without real notifications.'),
        notificationTarget: optionalStringSchema('Optional notification target id. Do not guess this value.'),
        notificationTemplate: optionalStringSchema('Optional notification message template. Supported placeholders include {title}, {source}, {author}, {url}, {reason}, {publishedDate}.'),
        notificationDeliveryMode: optionalEnumSchema(['single', 'split_blocks']),
        quietHoursEnabled: optionalBooleanSchema(),
        quietHoursStart: optionalStringSchema('Quiet hours start time in HH:mm, for example 22:00.'),
        quietHoursEnd: optionalStringSchema('Quiet hours end time in HH:mm, for example 08:00.'),
        maxNotificationsPerHour: optionalNumberSchema('Maximum notifications per task per hour. Use 0 or omit for no limit.'),
        notificationRetryDelayMs: optionalNumberSchema('Delay before retrying failed notifications, in milliseconds. Use 0 or omit for immediate retry.'),
        notificationMaxAttempts: optionalNumberSchema('Maximum send attempts for one notification. Use 0 or omit for no limit.'),
      }, ['taskId']),
    },
    {
      name: 'monitor_pause',
      description: 'Pause a monitor task.',
      inputSchema: objectSchema({ taskId: stringSchema('Task id.') }, ['taskId']),
    },
    {
      name: 'monitor_resume',
      description: 'Resume a paused monitor task.',
      inputSchema: objectSchema({ taskId: stringSchema('Task id.') }, ['taskId']),
    },
    {
      name: 'monitor_clear_outbox',
      description: 'Clear all outbox items for one task. Destructive: only call after the user explicitly confirms clearing that task queue.',
      inputSchema: objectSchema({
        taskId: stringSchema('Task id.'),
        confirmClear: optionalBooleanSchema(),
      }, ['taskId', 'confirmClear']),
    },
    {
      name: 'monitor_delete',
      description: 'Delete one monitor task and its stored state. Destructive: only call after the user explicitly confirms deleting that task.',
      inputSchema: objectSchema({
        taskId: stringSchema('Task id.'),
        confirmDelete: optionalBooleanSchema(),
      }, ['taskId', 'confirmDelete']),
    },
    {
      name: 'monitor_run_once',
      description: 'Run one monitor task once. It keeps baseline/dedupe/outbox safety.',
      inputSchema: objectSchema({ taskId: stringSchema('Task id.') }, ['taskId']),
    },
    {
      name: 'monitor_recent_events',
      description: 'Show recent outbox events for one task. This does not send notifications.',
      inputSchema: objectSchema({
        taskId: stringSchema('Task id.'),
        limit: optionalNumberSchema('Maximum events to return, 1-100.'),
      }, ['taskId']),
    },
    {
      name: 'monitor_recent_runs',
      description: 'Show recent run history summaries for one task. This does not include full event bodies or credentials.',
      inputSchema: objectSchema({
        taskId: stringSchema('Task id.'),
        limit: optionalNumberSchema('Maximum run summaries to return, 1-100.'),
      }, ['taskId']),
    },
    {
      name: 'monitor_notification_history',
      description: 'Show recent successful notification delivery summaries for one task. This does not include message bodies, targets, or credentials.',
      inputSchema: objectSchema({
        taskId: stringSchema('Task id.'),
        limit: optionalNumberSchema('Maximum notification summaries to return, 1-100.'),
      }, ['taskId']),
    },
    {
      name: 'monitor_backup_data',
      description: 'Create a local backup copy of Watchtower data. This does not restore, overwrite, clear, send notifications, or call AI models.',
      inputSchema: objectSchema({}),
    },
    {
      name: 'monitor_restore_data',
      description: 'Restore Watchtower data from a local backup directory under the configured backup root. Destructive: moves current data aside first, then replaces dataDir. Requires confirmRestore=true.',
      inputSchema: objectSchema({
        backupDir: stringSchema('Backup directory returned by monitor_backup_data. It must be inside the configured backup root.'),
        confirmRestore: optionalBooleanSchema(),
      }, ['backupDir', 'confirmRestore']),
    },
    {
      name: 'monitor_review_pending',
      description: 'Run one batch AI review pass for all review-enabled tasks, or for the provided task ids. Approved items can then be notified by the normal outbox flow.',
      inputSchema: objectSchema({
        taskIds: optionalStringArraySchema('Optional task ids to review. Empty means all enabled tasks with AI review turned on.'),
      }),
    },
    {
      name: 'monitor_get_pending_notifications',
      description: 'Get pending or recent unread notifications across tasks for external Agent processing. Returns structured event title, source, reason, and preview text.',
      inputSchema: objectSchema({
        limit: optionalNumberSchema('Maximum items to return (1-100, default 20).'),
        taskId: optionalStringSchema('Filter by specific task id.'),
        status: optionalStringSchema('Filter by item status, e.g. pending or failed.'),
      }),
    },
    {
      name: 'monitor_dispatch_notification',
      description: 'Dispatch an outbox notification or mark it as handled by the calling external Agent without duplicating messages.',
      inputSchema: objectSchema({
        taskId: stringSchema('Task id.'),
        itemId: stringSchema('Outbox item id.'),
        handledByAgent: optionalBooleanSchema('If true, marks the notification as handled by the calling Agent and dequeues it safely.'),
        channel: optionalStringSchema('Optional channel to dispatch through (in_app/webhook/bark/weixin).'),
      }, ['taskId', 'itemId']),
    },
    {
      name: 'monitor_send_instant_message',
      description: 'Send an instant notification message through Watchtower configured notification channels (in_app, webhook, bark, weixin).',
      inputSchema: objectSchema({
        title: stringSchema('Message title.'),
        body: stringSchema('Message body content.'),
        channel: optionalStringSchema('Notification channel (default: in_app).'),
        url: optionalStringSchema('Optional click URL.'),
      }, ['title', 'body']),
    },
    {
      name: 'monitor_supported_sources',
      description: 'List supported source aliases and normalized adapter source types.',
      inputSchema: objectSchema({}),
    },
    {
      name: 'persona_list',
      description: 'List WeChat agent persona drafts and the active persona id. This does not modify OpenClaw files.',
      inputSchema: objectSchema({}),
    },
    {
      name: 'persona_save',
      description: 'Create or update an editable WeChat agent persona draft stored inside Watchtower.',
      inputSchema: objectSchema({
        id: optionalStringSchema('Optional stable persona id. If omitted, one is derived from the name.'),
        name: stringSchema('Persona display name.'),
        description: optionalStringSchema('Short operator-facing note.'),
        soul: stringSchema('SOUL.md content for this WeChat agent persona.'),
        agents: optionalStringSchema('Optional AGENTS.md rules for tools, Watchtower MCP usage, and safety boundaries.'),
        user: optionalStringSchema('Optional USER.md notes about the user, preferences, and relationship context.'),
      }, ['name', 'soul']),
    },
    {
      name: 'persona_import_card',
      description: 'Import a Character Card/SillyTavern JSON as an editable WeChat persona draft.',
      inputSchema: objectSchema({
        id: optionalStringSchema('Optional stable persona id.'),
        cardJson: stringSchema('Character card JSON text.'),
      }, ['cardJson']),
    },
    {
      name: 'persona_activate',
      description: 'Set one Watchtower persona draft as active. This does not write OpenClaw SOUL.md.',
      inputSchema: objectSchema({ personaId: stringSchema('Persona id.') }, ['personaId']),
    },
    {
      name: 'persona_export_soul',
      description: 'Export the active or selected persona draft as SOUL.md text.',
      inputSchema: objectSchema({ personaId: optionalStringSchema('Persona id. Omit to export the active persona.') }),
    },
    {
      name: 'persona_sync_openclaw_soul',
      description: 'Write a persona draft into OpenClaw wechat-lite SOUL.md. Destructive: only call after explicit user confirmation; disabled unless the server allows persona sync.',
      inputSchema: objectSchema({
        personaId: stringSchema('Persona id.'),
        confirmSync: optionalBooleanSchema(),
      }, ['personaId', 'confirmSync']),
    },
    {
      name: 'persona_sync_openclaw_files',
      description: 'Write a persona draft into OpenClaw wechat-lite SOUL.md plus optional AGENTS.md and USER.md. Destructive: only call after explicit user confirmation; disabled unless the server allows persona sync.',
      inputSchema: objectSchema({
        personaId: stringSchema('Persona id.'),
        confirmSync: optionalBooleanSchema(),
      }, ['personaId', 'confirmSync']),
    },
  ];
}

export async function handleToolCall(controller: WatchtowerController, name: string, args: unknown, services: ToolCallServices = {}): Promise<unknown> {
  const input = asRecord(args);
  switch (name) {
    case 'monitor_create':
      return controller.createTask(toCreateTaskInput(input));
    case 'monitor_list':
      return { tasks: await controller.listTasks() };
    case 'monitor_status':
      return controller.status(optionalString(input.taskId));
    case 'monitor_update':
      return { task: await controller.updateTask(toUpdateTaskInput(input)) };
    case 'monitor_pause':
      return { task: await controller.pauseTask(requiredString(input.taskId, 'taskId')) };
    case 'monitor_resume':
      return { task: await controller.resumeTask(requiredString(input.taskId, 'taskId')) };
    case 'monitor_clear_outbox':
      return await controller.clearTaskOutbox({
        taskId: requiredString(input.taskId, 'taskId'),
        confirmClear: requiredBoolean(input.confirmClear, 'confirmClear'),
      });
    case 'monitor_delete':
      return await controller.deleteTask({
        taskId: requiredString(input.taskId, 'taskId'),
        confirmDelete: requiredBoolean(input.confirmDelete, 'confirmDelete'),
      });
    case 'monitor_run_once':
      return { result: await controller.runOnce(requiredString(input.taskId, 'taskId')) };
    case 'monitor_recent_events':
      return controller.recentEvents(requiredString(input.taskId, 'taskId'), optionalNumber(input.limit) ?? 10);
    case 'monitor_recent_runs':
      return controller.recentRuns(requiredString(input.taskId, 'taskId'), optionalNumber(input.limit) ?? 10);
    case 'monitor_notification_history':
      return controller.notificationHistory(requiredString(input.taskId, 'taskId'), optionalNumber(input.limit) ?? 20);
    case 'monitor_backup_data':
      return { result: await controller.backupData() };
    case 'monitor_restore_data':
      return {
        result: await controller.restoreData({
          backupDir: requiredString(input.backupDir, 'backupDir'),
          confirmRestore: requiredBoolean(input.confirmRestore, 'confirmRestore'),
        }),
      };
    case 'monitor_review_pending':
      return { result: await controller.reviewPendingOutbox(optionalStringArray(input.taskIds)) };
    case 'monitor_get_pending_notifications':
      return await controller.getPendingNotifications({
        limit: optionalNumber(input.limit),
        taskId: optionalString(input.taskId),
        status: optionalString(input.status),
      });
    case 'monitor_dispatch_notification':
      return await controller.dispatchNotification({
        taskId: requiredString(input.taskId, 'taskId'),
        itemId: requiredString(input.itemId, 'itemId'),
        handledByAgent: optionalBoolean(input.handledByAgent),
        channel: optionalString(input.channel),
      });
    case 'monitor_send_instant_message':
      return await controller.sendInstantMessage({
        title: requiredString(input.title, 'title'),
        body: requiredString(input.body, 'body'),
        channel: optionalString(input.channel),
        url: optionalString(input.url),
      });
    case 'monitor_supported_sources':
      return { sources: controller.supportedSources() };
    case 'persona_list':
      return await requirePersonaStore(services).list();
    case 'persona_save':
      return await requirePersonaStore(services).upsert(toUpsertPersonaInput(input));
    case 'persona_import_card':
      return await requirePersonaStore(services).importCharacterCard(toImportCharacterCardInput(input));
    case 'persona_activate':
      return await requirePersonaStore(services).activate(requiredString(input.personaId, 'personaId'));
    case 'persona_export_soul':
      return await requirePersonaStore(services).exportSoul(optionalString(input.personaId));
    case 'persona_sync_openclaw_soul':
      return await requirePersonaStore(services).syncOpenClawSoul(
        requiredString(input.personaId, 'personaId'),
        requiredBoolean(input.confirmSync, 'confirmSync'),
      );
    case 'persona_sync_openclaw_files':
      return await requirePersonaStore(services).syncOpenClawFiles(
        requiredString(input.personaId, 'personaId'),
        requiredBoolean(input.confirmSync, 'confirmSync'),
      );
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

export async function serveJsonRpc(controller: WatchtowerController, services: ToolCallServices = {}): Promise<void> {
  const lines = createInterface({ input: stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    await handleLine(controller, line, services);
  }
}

async function handleLine(controller: WatchtowerController, line: string, services: ToolCallServices): Promise<void> {
  const request = JSON.parse(line) as JsonRpcRequest;
  if (request.id === undefined) {
    if (request.method === 'notifications/initialized') return;
    return;
  }

  try {
    writeResponse(request.id, await dispatch(controller, request, services));
  } catch (error) {
    writeError(request.id, error);
  }
}

async function dispatch(controller: WatchtowerController, request: JsonRpcRequest, services: ToolCallServices): Promise<unknown> {
  switch (request.method) {
    case 'initialize':
      return {
        protocolVersion: '2024-11-05',
        serverInfo: { name: 'watchtower-mcp', version: '0.1.0' },
        capabilities: { tools: {} },
      };
    case 'tools/list':
      return { tools: toolDefinitions() };
    case 'tools/call': {
      const params = asRecord(request.params);
      const name = requiredString(params.name, 'name');
      return textResult(await handleToolCall(controller, name, params.arguments, services));
    }
    default:
      throw new Error(`Unsupported JSON-RPC method: ${request.method ?? '<missing>'}`);
  }
}

function requirePersonaStore(services: ToolCallServices): PersonaStore {
  if (!services.personaStore) throw new Error('Persona store is not configured for this MCP server');
  return services.personaStore;
}

function toUpsertPersonaInput(input: Record<string, unknown>): UpsertPersonaInput {
  return {
    id: optionalString(input.id),
    name: requiredString(input.name, 'name'),
    description: optionalString(input.description),
    soul: requiredString(input.soul, 'soul'),
    agents: optionalString(input.agents),
    user: optionalString(input.user),
  };
}

function toImportCharacterCardInput(input: Record<string, unknown>): ImportCharacterCardInput {
  return {
    id: optionalString(input.id),
    cardJson: requiredString(input.cardJson, 'cardJson'),
  };
}

function writeResponse(id: JsonRpcId, result: unknown): void {
  stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}

function writeError(id: JsonRpcId, error: unknown): void {
  stdout.write(`${JSON.stringify({
    jsonrpc: '2.0',
    id,
    error: {
      code: -32000,
      message: error instanceof Error ? error.message : String(error),
    },
  })}\n`);
}

function textResult(value: unknown): { content: Array<{ type: 'text'; text: string }> } {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
}

function toCreateTaskInput(input: Record<string, unknown>): CreateTaskInput {
  return {
    sourceType: requiredString(input.sourceType, 'sourceType'),
    target: optionalString(input.target),
    monitors: optionalMonitors(input.monitors),
    name: optionalString(input.name),
    profile: optionalTaskProfile(input.profile),
    keywords: optionalStringArray(input.keywords),
    intervalMs: optionalNumber(input.intervalMs),
    aiStrategy: optionalAiStrategy(input.aiStrategy),
    aiReviewEnabled: optionalBoolean(input.aiReviewEnabled),
    aiReviewInstructions: optionalString(input.aiReviewInstructions),
    aiReviewIntervalMs: optionalNumber(input.aiReviewIntervalMs),
    aiReviewMaxItemsPerRun: optionalNumber(input.aiReviewMaxItemsPerRun),
    aiReviewMaxItemsPerDay: optionalNumber(input.aiReviewMaxItemsPerDay),
    aiReviewMaxItemsPerMonth: optionalNumber(input.aiReviewMaxItemsPerMonth),
    aiReviewMode: optionalAiReviewMode(input.aiReviewMode),
    aiReviewOnError: optionalAiReviewOnError(input.aiReviewOnError),
    enabled: optionalBoolean(input.enabled),
    notificationChannel: optionalString(input.notificationChannel),
    notificationTarget: optionalString(input.notificationTarget),
    notificationTemplate: optionalString(input.notificationTemplate),
    notificationDeliveryMode: optionalNotificationDeliveryMode(input.notificationDeliveryMode),
    quietHoursEnabled: optionalBoolean(input.quietHoursEnabled),
    quietHoursStart: optionalString(input.quietHoursStart),
    quietHoursEnd: optionalString(input.quietHoursEnd),
    maxNotificationsPerHour: optionalNumber(input.maxNotificationsPerHour),
    notificationRetryDelayMs: optionalNumber(input.notificationRetryDelayMs),
    notificationMaxAttempts: optionalNumber(input.notificationMaxAttempts),
  };
}

function toUpdateTaskInput(input: Record<string, unknown>): UpdateTaskInput {
  return {
    taskId: requiredString(input.taskId, 'taskId'),
    name: optionalString(input.name),
    enabled: optionalBoolean(input.enabled),
    profile: optionalTaskProfile(input.profile),
    keywords: optionalStringArray(input.keywords),
    intervalMs: optionalNumber(input.intervalMs),
    aiStrategy: optionalAiStrategy(input.aiStrategy),
    aiReviewEnabled: optionalBoolean(input.aiReviewEnabled),
    aiReviewInstructions: optionalString(input.aiReviewInstructions),
    aiReviewIntervalMs: optionalNumber(input.aiReviewIntervalMs),
    aiReviewMaxItemsPerRun: optionalNumber(input.aiReviewMaxItemsPerRun),
    aiReviewMaxItemsPerDay: optionalNumber(input.aiReviewMaxItemsPerDay),
    aiReviewMaxItemsPerMonth: optionalNumber(input.aiReviewMaxItemsPerMonth),
    aiReviewMode: optionalAiReviewMode(input.aiReviewMode),
    aiReviewOnError: optionalAiReviewOnError(input.aiReviewOnError),
    notificationChannel: optionalString(input.notificationChannel),
    notificationTarget: optionalString(input.notificationTarget),
    notificationTemplate: optionalString(input.notificationTemplate),
    notificationDeliveryMode: optionalNotificationDeliveryMode(input.notificationDeliveryMode),
    quietHoursEnabled: optionalBoolean(input.quietHoursEnabled),
    quietHoursStart: optionalString(input.quietHoursStart),
    quietHoursEnd: optionalString(input.quietHoursEnd),
    maxNotificationsPerHour: optionalNumber(input.maxNotificationsPerHour),
    notificationRetryDelayMs: optionalNumber(input.notificationRetryDelayMs),
    notificationMaxAttempts: optionalNumber(input.notificationMaxAttempts),
  };
}

function objectSchema(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: 'object', properties, required, additionalProperties: false };
}

function stringSchema(description: string): Record<string, unknown> {
  return { type: 'string', description };
}

function optionalStringSchema(description: string): Record<string, unknown> {
  return { ...stringSchema(description) };
}

function optionalStringArraySchema(description: string): Record<string, unknown> {
  return { type: 'array', items: { type: 'string' }, description };
}

function optionalMonitorsSchema(): Record<string, unknown> {
  return {
    type: 'array',
    description: 'Multiple monitor items under one task. Each item can have its own target, label, keywords, and scan options.',
    items: objectSchema({
      id: optionalStringSchema('Optional stable monitor item id.'),
      type: optionalStringSchema('Optional source type override. Omit to use sourceType.'),
      target: stringSchema('Target for this monitor item, for example search:keyword, user:id, topic:name, note:id, or comments:id.'),
      label: optionalStringSchema('Human readable monitor item label.'),
      filters: objectSchema({
        keywords: optionalStringArraySchema('Keywords for this monitor item. Empty means every new item under this monitor matches.'),
        caseSensitive: optionalBooleanSchema(),
      }),
      scan: objectSchema({
        body: optionalBooleanSchema(),
        comments: optionalBooleanSchema(),
        images: optionalBooleanSchema(),
        ocr: optionalBooleanSchema(),
      }),
    }, ['target']),
  };
}

function optionalNumberSchema(description: string): Record<string, unknown> {
  return { type: 'number', description };
}

function optionalBooleanSchema(description?: string): Record<string, unknown> {
  return description ? { type: 'boolean', description } : { type: 'boolean' };
}

function optionalEnumSchema(values: string[]): Record<string, unknown> {
  return { type: 'string', enum: values };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
  return {};
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required`);
  return value.trim();
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function optionalStringArray(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error('keywords must be an array of strings');
  }
  return value;
}

function optionalMonitors(value: unknown): CreateTaskInput['monitors'] {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error('monitors must be an array');
  return value.map((item) => {
    const monitor = asRecord(item);
    const filters = monitor.filters === undefined ? undefined : asRecord(monitor.filters);
    const scan = monitor.scan === undefined ? undefined : asRecord(monitor.scan);
    return {
      id: optionalString(monitor.id),
      type: optionalString(monitor.type),
      target: requiredString(monitor.target, 'monitor.target'),
      label: optionalString(monitor.label),
      filters: filters === undefined ? undefined : {
        keywords: optionalStringArray(filters.keywords),
        caseSensitive: optionalBoolean(filters.caseSensitive),
      },
      scan: scan === undefined ? undefined : {
        body: optionalBoolean(scan.body),
        comments: optionalBoolean(scan.comments),
        images: optionalBoolean(scan.images),
        ocr: optionalBoolean(scan.ocr),
      },
    };
  });
}

function optionalNumber(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Expected a finite number');
  return value;
}

function optionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new Error('Expected a boolean');
  return value;
}

function requiredBoolean(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${name} is required`);
  return value;
}

function optionalAiStrategy(value: unknown): CreateTaskInput['aiStrategy'] {
  if (value === undefined) return undefined;
  if (value === 'rules_only' || value === 'ai_on_suspect' || value === 'ai_on_new_item') return value;
  throw new Error('aiStrategy must be rules_only, ai_on_suspect, or ai_on_new_item');
}

function optionalTaskProfile(value: unknown): CreateTaskInput['profile'] {
  if (value === undefined) return undefined;
  if (value === 'test' || value === 'production') return value;
  throw new Error('profile must be test or production');
}

function optionalAiReviewMode(value: unknown): CreateTaskInput['aiReviewMode'] {
  if (value === undefined) return undefined;
  if (value === 'strict' || value === 'balanced' || value === 'loose') return value;
  throw new Error('aiReviewMode must be strict, balanced, or loose');
}

function optionalAiReviewOnError(value: unknown): CreateTaskInput['aiReviewOnError'] {
  if (value === undefined) return undefined;
  if (value === 'hold' || value === 'send_by_rules') return value;
  throw new Error('aiReviewOnError must be hold or send_by_rules');
}

function optionalNotificationDeliveryMode(value: unknown): CreateTaskInput['notificationDeliveryMode'] {
  if (value === undefined) return undefined;
  if (value === 'single' || value === 'split_blocks') return value;
  throw new Error('notificationDeliveryMode must be single or split_blocks');
}
