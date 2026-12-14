import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AiReviewItem, AiReviewer, MonitorTask, NormalizedEvent, NotificationPort, OutboxItem, SourceAdapter } from '@watchtower-mcp/core';
import { WatchtowerController, type WatchtowerControllerOptions, handleToolCall, toolDefinitions } from '../src/index.js';
import { PersonaStore } from '../src/persona-store.js';
import { CompositeNotificationPort, InAppNotificationProvider } from '@watchtower-mcp/notifications';

test('creates a task with source aliases and lists status', async () => {
  await withController(async (controller) => {
    const created = await controller.createTask({
      sourceType: 'bili',
      target: 'AI',
      keywords: ['Agent', 'Agent'],
      intervalMs: 60_000,
    });

    assert.equal(created.created, true);
    assert.equal(created.task.source.type, 'agent-reach:bilibili');
    assert.deepEqual(created.task.filters.keywords, ['Agent']);

    const status = await controller.status(created.task.id);
    assert.equal(status.tasks.length, 1);
    assert.equal(status.tasks[0]?.status.baselineEstablished, false);
    assert.equal(status.tasks[0]?.status.due, true);
  });
});

test('creates and runs one task with multiple monitor items', async () => {
  const adapter = new TargetedSequenceAdapter({
    'https://example.com/a.xml': [
      [event('a-old', 'old keep')],
      [event('a-old', 'old keep'), event('a-new', 'new keep')],
    ],
    'https://example.com/b.xml': [
      [event('b-old', 'old coupon')],
      [event('b-old', 'old coupon'), event('b-new', 'new coupon')],
    ],
  });

  await withController(async (controller) => {
    const created = await controller.createTask({
      sourceType: 'rss',
      name: '多来源监控',
      intervalMs: 60_000,
      monitors: [
        { target: 'https://example.com/a.xml', label: 'A feed', filters: { keywords: ['keep'] } },
        { target: 'https://example.com/b.xml', label: 'B feed', filters: { keywords: ['coupon'] } },
      ],
    });

    assert.equal(created.task.monitors?.length, 2);
    assert.equal(created.task.source.target, 'https://example.com/a.xml');

    const baseline = await controller.runOnce(created.task.id);
    const next = await controller.runOnce(created.task.id);
    const recent = await controller.recentEvents(created.task.id);

    assert.equal(baseline.baselineAdded, 2);
    assert.equal(next.queued, 2);
    assert.deepEqual(recent.outbox.map((item) => item.eventId).sort(), ['rss:a-new', 'rss:b-new']);
  }, { 'agent-reach:rss': adapter });
});

test('extends an existing named task instead of splitting monitor items into separate tasks', async () => {
  await withController(async (controller) => {
    const first = await controller.createTask({
      sourceType: 'rss',
      name: '同一组监控',
      intervalMs: 60_000,
      monitors: [
        { target: 'https://example.com/a.xml', label: 'A feed', filters: { keywords: ['keep'] } },
      ],
      notificationChannel: 'noop',
    });
    const second = await controller.createTask({
      sourceType: 'rss',
      name: '同一组监控',
      intervalMs: 60_000,
      monitors: [
        { target: 'https://example.com/b.xml', label: 'B feed', filters: { keywords: ['coupon'] } },
      ],
      notificationChannel: 'weixin',
      notificationTarget: 'me',
    });

    const tasks = await controller.listTasks();

    assert.equal(first.created, true);
    assert.equal(second.created, false);
    assert.equal(second.task.id, first.task.id);
    assert.equal(tasks.length, 1);
    assert.deepEqual(tasks[0]?.monitors?.map((monitor) => monitor.target), [
      'https://example.com/a.xml',
      'https://example.com/b.xml',
    ]);
    assert.equal(tasks[0]?.notification.channel, 'weixin');
  });
});

test('status shows newly added monitor item as not baselined until it runs once', async () => {
  const adapter = new TargetedSequenceAdapter({
    'https://example.com/a.xml': [
      [event('a-old', 'old keep')],
      [event('a-old', 'old keep'), event('a-new', 'new keep')],
    ],
    'https://example.com/b.xml': [
      [event('b-old', 'old coupon')],
    ],
  });

  await withController(async (controller) => {
    const first = await controller.createTask({
      sourceType: 'rss',
      name: '同一组监控',
      intervalMs: 60_000,
      monitors: [
        { id: 'a-feed', target: 'https://example.com/a.xml', label: 'A feed', filters: { keywords: ['keep'] } },
      ],
    });
    await controller.runOnce(first.task.id);
    const second = await controller.createTask({
      sourceType: 'rss',
      name: '同一组监控',
      intervalMs: 60_000,
      monitors: [
        { id: 'b-feed', target: 'https://example.com/b.xml', label: 'B feed', filters: { keywords: ['coupon'] } },
      ],
    });

    const beforeRun = await controller.status(second.task.id);
    assert.equal(beforeRun.tasks[0]?.status.baselineEstablished, false);
    assert.deepEqual(beforeRun.tasks[0]?.status.monitors.map((monitor) => ({
      id: monitor.id,
      baselineEstablished: monitor.baselineEstablished,
    })), [
      { id: 'a-feed', baselineEstablished: true },
      { id: 'b-feed', baselineEstablished: false },
    ]);

    const result = await controller.runOnce(second.task.id);
    const afterRun = await controller.status(second.task.id);

    assert.equal(result.baselineAdded, 1);
    assert.equal(result.queued, 1);
    assert.equal(afterRun.tasks[0]?.status.baselineEstablished, true);
    assert.deepEqual(afterRun.tasks[0]?.status.monitors.map((monitor) => ({
      id: monitor.id,
      baselineEstablished: monitor.baselineEstablished,
    })), [
      { id: 'a-feed', baselineEstablished: true },
      { id: 'b-feed', baselineEstablished: true },
    ]);
  }, { 'agent-reach:rss': adapter });
});

test('runOnce establishes baseline then queues matching new events', async () => {
  const adapter = new SequenceAdapter([
    [event('one', 'first Agent post')],
    [event('one', 'first Agent post'), event('two', 'second Agent post')],
  ]);

  await withController(async (controller) => {
    const { task } = await controller.createTask({
      sourceType: 'rss',
      target: 'https://example.com/feed.xml',
      keywords: ['Agent'],
      intervalMs: 60_000,
      notificationChannel: 'weixin',
    });

    const baseline = await controller.runOnce(task.id);
    assert.equal(baseline.baselineAdded, 1);
    assert.equal(baseline.queued, 0);
    const afterBaseline = await controller.status(task.id);
    assert.equal(afterBaseline.tasks[0]?.status.due, false);
    assert.ok(afterBaseline.tasks[0]?.status.nextRunAt);

    const next = await controller.runOnce(task.id);
    assert.equal(next.baselineAdded, 0);
    assert.equal(next.queued, 1);

    const recent = await controller.recentEvents(task.id);
    assert.equal(recent.outbox[0]?.eventId, 'rss:two');
    await controller.sendNextNotification(task.id, { confirmRealSend: true });
    const afterSend = await controller.status(task.id);
    assert.equal(afterSend.tasks[0]?.status.recentNotifications[0]?.title, 'second Agent post');
    const notifications = await controller.notificationHistory(task.id);
    assert.equal(notifications.notifications.length, 1);
    assert.equal(notifications.notifications[0]?.title, 'second Agent post');
    assert.equal(notifications.notifications[0]?.source, 'rss');
    const runs = await controller.recentRuns(task.id);
    assert.equal(runs.runs.length, 2);
    assert.equal(runs.runs.at(-1)?.queued, 1);
  }, { 'agent-reach:rss': adapter }, {
    allowRealNotifications: true,
    notificationEnv: { WATCHTOWER_WEIXIN_DRY_RUN: '0' },
    notificationPort: new RecordingNotificationPort(),
  });
});

test('tool call wrapper returns supported sources and can pause tasks', async () => {
  await withController(async (controller) => {
    const supported = await handleToolCall(controller, 'monitor_supported_sources', {});
    assert.ok(JSON.stringify(supported).includes('bilibili'));
    assert.ok(JSON.stringify(supported).includes('github'));
    assert.ok(JSON.stringify(supported).includes('youtube'));
    assert.ok(JSON.stringify(supported).includes('reddit'));
    assert.ok(JSON.stringify(supported).includes('taobao'));
    assert.ok(JSON.stringify(supported).includes('douyin'));

    const created = await handleToolCall(controller, 'monitor_create', {
      sourceType: 'v2ex',
      target: 'hot',
      profile: 'production',
      intervalMs: 60_000,
    });
    const taskId = (created as { task: MonitorTask }).task.id;
    assert.equal((created as { task: MonitorTask }).task.profile, 'production');
    const paused = await handleToolCall(controller, 'monitor_pause', { taskId });

    assert.equal((paused as { task: MonitorTask }).task.enabled, false);
  });
});

test('tool definitions include recent run history lookup', () => {
  assert.ok(toolDefinitions().some((tool) => tool.name === 'monitor_recent_runs'));
  assert.ok(toolDefinitions().some((tool) => tool.name === 'monitor_notification_history'));
  assert.ok(toolDefinitions().some((tool) => tool.name === 'monitor_backup_data'));
  assert.ok(toolDefinitions().some((tool) => tool.name === 'monitor_restore_data'));
  assert.ok(toolDefinitions().some((tool) => tool.name === 'monitor_clear_outbox'));
  assert.ok(toolDefinitions().some((tool) => tool.name === 'monitor_delete'));
  assert.ok(toolDefinitions().some((tool) => tool.name === 'persona_save'));
  assert.ok(toolDefinitions().some((tool) => tool.name === 'persona_import_card'));
  assert.ok(toolDefinitions().some((tool) => tool.name === 'persona_sync_openclaw_soul'));
  assert.ok(toolDefinitions().some((tool) => tool.name === 'persona_sync_openclaw_files'));
  assert.ok(JSON.stringify(toolDefinitions()).includes('production'));
});

test('tool call wrapper manages WeChat persona drafts through MCP tools', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-mcp-persona-'));
  const controller = new WatchtowerController({ dataDir });
  const personaStore = new PersonaStore({ dataDir, now: () => new Date('2026-08-26T00:00:00.000Z') });

  try {
    const saved = await handleToolCall(controller, 'persona_save', {
      id: 'wechat',
      name: '微信通道',
      description: '轻量聊天窗口',
      soul: '# SOUL\n\n只保留微信沟通需要的人设。',
      agents: '# AGENTS\n\n使用 Watchtower MCP。',
      user: '# USER\n\n用户喜欢短回复。',
    }, { personaStore });
    assert.equal((saved as { persona: { id: string } }).persona.id, 'wechat');

    const listed = await handleToolCall(controller, 'persona_list', {}, { personaStore });
    assert.equal((listed as { personas: unknown[] }).personas.length, 1);
    assert.equal((listed as { activePersonaId: string }).activePersonaId, 'wechat');

    const activated = await handleToolCall(controller, 'persona_activate', { personaId: 'wechat' }, { personaStore });
    assert.equal((activated as { activePersonaId: string }).activePersonaId, 'wechat');

    const exported = await handleToolCall(controller, 'persona_export_soul', {}, { personaStore });
    assert.match((exported as { soul: string }).soul, /微信沟通/);

    const imported = await handleToolCall(controller, 'persona_import_card', {
      cardJson: JSON.stringify({ data: { name: '短句助手', personality: '简短可靠。' } }),
    }, { personaStore });
    assert.equal((imported as { persona: { name: string } }).persona.name, '短句助手');
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('tool call wrapper accepts notification metadata without guessing targets', async () => {
  await withController(async (controller) => {
    const created = await handleToolCall(controller, 'monitor_create', {
      sourceType: 'rss',
      target: 'https://example.com/feed.xml',
      notificationChannel: 'noop',
      notificationTemplate: '标题：{title}\n链接：{url}',
      quietHoursEnabled: true,
      quietHoursStart: '22:00',
      quietHoursEnd: '08:00',
      maxNotificationsPerHour: 3,
      notificationRetryDelayMs: 120_000,
      notificationMaxAttempts: 3,
    });
    const task = (created as { task: MonitorTask }).task;
    assert.equal(task.notification.channel, 'noop');
    assert.equal(task.notification.target, undefined);
    assert.equal(task.notification.template, '标题：{title}\n链接：{url}');
    assert.equal(task.notification.quietHours?.start, '22:00');
    assert.equal(task.notification.quietHours?.end, '08:00');
    assert.equal(task.notification.rateLimit?.maxPerHour, 3);
    assert.equal(task.notification.retryDelayMs, 120_000);
    assert.equal(task.notification.maxAttempts, 3);

    const updated = await handleToolCall(controller, 'monitor_update', {
      taskId: task.id,
      notificationChannel: 'weixin',
      notificationTarget: 'test-target',
      quietHoursEnabled: false,
      maxNotificationsPerHour: 0,
      notificationRetryDelayMs: 0,
      notificationMaxAttempts: 0,
    });
    assert.equal((updated as { task: MonitorTask }).task.notification.channel, 'weixin');
    assert.equal((updated as { task: MonitorTask }).task.notification.target, 'test-target');
    assert.equal((updated as { task: MonitorTask }).task.notification.quietHours, undefined);
    assert.equal((updated as { task: MonitorTask }).task.notification.rateLimit, undefined);
    assert.equal((updated as { task: MonitorTask }).task.notification.retryDelayMs, undefined);
    assert.equal((updated as { task: MonitorTask }).task.notification.maxAttempts, undefined);
  });
});

test('agent can query pending notifications, dispatch them, or send instant messages via MCP tools', async () => {
  const adapter = new SequenceAdapter([
    [event('item-1', '极客首发：新模型发布')],
    [event('item-1', '极客首发：新模型发布'), event('item-2', '重磅深度长文更新')],
  ]);
  const inApp = new InAppNotificationProvider('in_app');
  const compositePort = new CompositeNotificationPort({
    defaultChannel: 'in_app',
    providers: [inApp],
  });

  await withController(async (controller) => {
    const { task } = await controller.createTask({
      sourceType: 'rss',
      target: 'https://example.com/ai.xml',
      keywords: ['发布', '更新'],
      notificationChannel: 'in_app',
    });
    await controller.runOnce(task.id);
    await controller.runOnce(task.id);

    const pendingRes = await handleToolCall(controller, 'monitor_get_pending_notifications', {
      taskId: task.id,
      limit: 10,
    }) as { total: number; items: any[] };

    assert.equal(pendingRes.total, 1);
    assert.equal(pendingRes.items[0]?.taskId, task.id);
    assert.equal(pendingRes.items[0]?.event.title, '重磅深度长文更新');
    assert.match(pendingRes.items[0]?.previewText, /重磅深度长文更新/);

    const itemId = pendingRes.items[0]!.itemId;
    const dispatchRes = await handleToolCall(controller, 'monitor_dispatch_notification', {
      taskId: task.id,
      itemId,
      handledByAgent: true,
    }) as { ok: boolean; message: string };

    assert.equal(dispatchRes.ok, true);

    const afterQuery = await handleToolCall(controller, 'monitor_get_pending_notifications', {
      taskId: task.id,
    }) as { total: number };
    assert.equal(afterQuery.total, 0);

    const instantRes = await handleToolCall(controller, 'monitor_send_instant_message', {
      title: 'Agent 紧急通报',
      body: '服务器性能指标异常，请速查！',
      channel: 'in_app',
    }) as { ok: boolean; message: string };

    assert.equal(instantRes.ok, true);
    assert.equal(inApp.getUnreadCount(), 1);
    assert.equal(inApp.getUnread()[0]?.title, 'Agent 紧急通报');
  }, { 'agent-reach:rss': adapter }, {
    notificationPort: compositePort,
  });
});

test('tool call wrapper accepts AI review config and batches one review pass', async () => {
  const reviewer = new FakeAiReviewer();

  await withController(async (controller) => {
    const createdA = await handleToolCall(controller, 'monitor_create', {
      sourceType: 'rss',
      target: 'https://example.com/a.xml',
      keywords: ['keep'],
      intervalMs: 60_000,
      aiReviewEnabled: true,
      aiReviewInstructions: 'Only approve keep items.',
      aiReviewIntervalMs: 60_000,
      aiReviewMaxItemsPerRun: 10,
      aiReviewMaxItemsPerDay: 50,
      aiReviewMaxItemsPerMonth: 1000,
      aiReviewMode: 'strict',
      aiReviewOnError: 'hold',
    });
    const createdB = await handleToolCall(controller, 'monitor_create', {
      sourceType: 'rss',
      target: 'https://example.com/b.xml',
      keywords: ['keep'],
      intervalMs: 60_000,
      aiReviewEnabled: true,
    });
    const taskA = (createdA as { task: MonitorTask }).task;
    const taskB = (createdB as { task: MonitorTask }).task;

    assert.equal(taskA.ai.review?.enabled, true);
    assert.equal(taskA.ai.review?.instructions, 'Only approve keep items.');
    assert.equal(taskA.ai.review?.intervalMs, 60_000);
    assert.equal(taskA.ai.review?.maxItemsPerRun, 10);
    assert.equal(taskA.ai.review?.maxItemsPerDay, 50);
    assert.equal(taskA.ai.review?.maxItemsPerMonth, 1000);
    assert.equal(taskA.ai.review?.mode, 'strict');

    await handleToolCall(controller, 'monitor_run_once', { taskId: taskA.id });
    await handleToolCall(controller, 'monitor_run_once', { taskId: taskB.id });
    await handleToolCall(controller, 'monitor_run_once', { taskId: taskA.id });
    await handleToolCall(controller, 'monitor_run_once', { taskId: taskB.id });

    const reviewed = await handleToolCall(controller, 'monitor_review_pending', {});
    assert.equal((reviewed as { result: { reviewed: number } }).result.reviewed, 2);
    assert.equal(reviewer.calls.length, 1);
    assert.equal(reviewer.calls[0]?.length, 2);

    const status = await controller.status();
    const statusA = status.tasks.find((task) => task.id === taskA.id);
    const statusB = status.tasks.find((task) => task.id === taskB.id);
    assert.equal(statusA?.status.pendingOutboxCount, 1);
    assert.equal(statusA?.status.aiReviewUsageToday.reviewed, 1);
    assert.equal(statusA?.status.aiReviewUsageToday.maxItemsPerDay, 50);
    assert.equal(statusA?.status.aiReviewUsageToday.reviewedThisMonth, 1);
    assert.equal(statusA?.status.aiReviewUsageToday.maxItemsPerMonth, 1000);
    assert.equal(statusB?.status.pendingOutboxCount, 1);
  }, {
    'agent-reach:rss': new SequenceAdapter([
      [event('baseline', 'baseline keep')],
      [event('baseline', 'baseline keep')],
      [event('baseline', 'baseline keep'), event('a', 'new keep item')],
      [event('baseline', 'baseline keep'), event('b', 'new keep item')],
    ]),
  }, { aiReviewer: reviewer });
});

test('controller saves AI review tasks and runs selected monitor tasks', async () => {
  const reviewer = new FakeAiReviewer();

  await withController(async (controller) => {
    const createdA = await controller.createTask({
      sourceType: 'rss',
      target: 'https://example.com/a.xml',
      keywords: ['keep'],
      intervalMs: 60_000,
      aiReviewEnabled: true,
    });
    const createdB = await controller.createTask({
      sourceType: 'rss',
      target: 'https://example.com/b.xml',
      keywords: ['keep'],
      intervalMs: 60_000,
      aiReviewEnabled: true,
    });
    const modelConfig = await controller.upsertAiModelConfig({
      name: 'DeepSeek',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKeyEnv: 'WATCHTOWER_DEEPSEEK_API_KEY',
      models: ['deepseek-chat', 'deepseek-reasoner'],
    });

    const saved = await controller.upsertAiReviewTask({
      name: '小红书审核',
      taskIds: [createdA.task.id],
      provider: 'custom_api',
      modelConfigId: modelConfig.modelConfig.id,
      model: 'deepseek-chat',
      mode: 'strict',
      instructions: '只通过 keep',
      intervalMs: 60_000,
      maxItemsPerRun: 5,
      maxItemsPerDay: 20,
      maxItemsPerMonth: 500,
    });
    assert.equal(saved.created, true);
    assert.equal(saved.reviewTask.taskIds.length, 1);
    assert.equal(saved.reviewTask.modelConfigId, modelConfig.modelConfig.id);
    assert.equal(saved.reviewTask.model, 'deepseek-chat');
    assert.equal(saved.reviewTask.apiKeyEnv, 'WATCHTOWER_DEEPSEEK_API_KEY');
    assert.equal(saved.reviewTask.maxItemsPerMonth, 500);
    assert.equal((await controller.listAiReviewTasks()).reviewTasks.length, 1);
    await assert.rejects(
      () => controller.upsertAiReviewTask({
        name: '缺少模型配置',
        taskIds: [createdA.task.id],
        provider: 'custom_api',
        mode: 'balanced',
      }),
      /must select a model config/,
    );
    await assert.rejects(
      () => controller.upsertAiReviewTask({
        name: '缺少模型',
        taskIds: [createdA.task.id],
        provider: 'custom_api',
        modelConfigId: modelConfig.modelConfig.id,
        mode: 'balanced',
      }),
      /must select a model from selected config/,
    );
    await assert.rejects(
      () => controller.deleteAiModelConfig({ id: modelConfig.modelConfig.id, confirmDelete: true }),
      /used by review task/,
    );
    await assert.rejects(
      () => controller.deleteAiReviewTask({ id: saved.reviewTask.id, confirmDelete: false }),
      /confirmDelete must be true/,
    );
    const defaultReview = await controller.upsertAiReviewTask({
      name: '默认审核',
      taskIds: [createdA.task.id],
      provider: 'openclaw_default',
      mode: 'strict',
      instructions: '只通过 keep',
      intervalMs: 60_000,
    });

    await controller.runOnce(createdA.task.id);
    await controller.runOnce(createdB.task.id);
    await controller.runOnce(createdA.task.id);
    await controller.runOnce(createdB.task.id);

    const run = await controller.runAiReviewTask(defaultReview.reviewTask.id);
    assert.equal(run.result.reviewed, 1);
    assert.equal(reviewer.calls[0]?.[0]?.task.id, createdA.task.id);
    const status = await controller.status(createdA.task.id);
    assert.equal(status.tasks[0]?.status.reviewHistoryCount, 1);
    assert.equal(status.tasks[0]?.status.recentAiReviews[0]?.decision, 'approved');
    assert.equal(status.tasks[0]?.status.recentAiReviews[0]?.reason, 'test approval');
    assert.equal(status.tasks[0]?.status.recentAiReviews[0]?.title, 'new keep');
    assert.match(status.tasks[0]?.status.recentAiReviews[0]?.promptVersion ?? '', /^sha256:[a-f0-9]{12}$/);

    const deleted = await controller.deleteAiReviewTask({ id: saved.reviewTask.id, confirmDelete: true });
    assert.equal(deleted.deleted, true);
    assert.equal((await controller.listAiReviewTasks()).reviewTasks.length, 1);
    const deletedDefault = await controller.deleteAiReviewTask({ id: defaultReview.reviewTask.id, confirmDelete: true });
    assert.equal(deletedDefault.deleted, true);
    assert.equal((await controller.listAiReviewTasks()).reviewTasks.length, 0);
    const deletedModelConfig = await controller.deleteAiModelConfig({ id: modelConfig.modelConfig.id, confirmDelete: true });
    assert.equal(deletedModelConfig.deleted, true);
  }, {
    'agent-reach:rss': new TargetedSequenceAdapter({
      'https://example.com/a.xml': [
        [event('a-old', 'baseline keep')],
        [event('a-old', 'baseline keep'), event('a-new', 'new keep')],
      ],
      'https://example.com/b.xml': [
        [event('b-old', 'baseline keep')],
        [event('b-old', 'baseline keep'), event('b-new', 'new keep')],
      ],
    }),
  }, { aiReviewer: reviewer });
});

test('controller can save model API configs before models are enabled', async () => {
  await withController(async (controller) => {
    const created = await controller.upsertAiModelConfig({
      name: 'Ollama local',
      provider: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      models: [],
    });

    assert.equal(created.created, true);
    assert.equal(created.modelConfig.provider, 'ollama');
    assert.deepEqual(created.modelConfig.models, []);

    const saved = await controller.upsertAiModelConfig({
      id: created.modelConfig.id,
      models: ['qwen2.5-coder:7b', 'qwen2.5-coder:7b'],
    });
    assert.deepEqual(saved.modelConfig.models, ['qwen2.5-coder:7b']);
  });
});

test('clear outbox and delete task require explicit confirmation', async () => {
  const adapter = new SequenceAdapter([
    [event('one', 'first Agent post')],
    [event('one', 'first Agent post'), event('two', 'second Agent post')],
  ]);

  await withController(async (controller) => {
    const { task } = await controller.createTask({
      sourceType: 'rss',
      target: 'https://example.com/feed.xml',
      keywords: ['Agent'],
      intervalMs: 60_000,
    });
    await controller.runOnce(task.id);
    await controller.runOnce(task.id);
    assert.equal((await controller.recentEvents(task.id)).outbox.length, 1);

    await assert.rejects(
      () => controller.clearTaskOutbox({ taskId: task.id, confirmClear: false }),
      /confirmClear/,
    );
    const cleared = await handleToolCall(controller, 'monitor_clear_outbox', { taskId: task.id, confirmClear: true });
    assert.equal((cleared as { cleared: number }).cleared, 1);
    assert.equal((await controller.recentEvents(task.id)).outbox.length, 0);

    await assert.rejects(
      () => controller.deleteTask({ taskId: task.id, confirmDelete: false }),
      /confirmDelete/,
    );
    const deleted = await handleToolCall(controller, 'monitor_delete', { taskId: task.id, confirmDelete: true });
    assert.equal((deleted as { deleted: boolean }).deleted, true);
    assert.equal((await controller.listTasks()).length, 0);
  }, { 'agent-reach:rss': adapter });
});

test('tool call wrapper returns recent run history summaries', async () => {
  await withController(async (controller) => {
    const created = await handleToolCall(controller, 'monitor_create', {
      sourceType: 'rss',
      target: 'https://example.com/feed.xml',
      keywords: ['Agent'],
      intervalMs: 60_000,
    });
    const taskId = (created as { task: MonitorTask }).task.id;
    await handleToolCall(controller, 'monitor_run_once', { taskId });

    const runs = await handleToolCall(controller, 'monitor_recent_runs', { taskId, limit: 5 });
    assert.equal((runs as { runs: unknown[] }).runs.length, 1);
    assert.equal((runs as { runs: Array<{ status: string }> }).runs[0]?.status, 'ok');
  }, { 'agent-reach:rss': new SequenceAdapter([[event('one', 'first Agent post')]]) });
});

test('tool call wrapper can create a local data backup', async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'watchtower-controller-backup-'));
  const dataDir = join(rootDir, 'data');
  const backupRoot = join(rootDir, 'backups');
  const controller = new WatchtowerController({ dataDir, backupRoot });

  try {
    await handleToolCall(controller, 'monitor_create', {
      sourceType: 'rss',
      target: 'https://example.com/feed.xml',
      intervalMs: 60_000,
    });
    const backup = await handleToolCall(controller, 'monitor_backup_data', {});
    assert.equal((backup as { result: { copied: boolean } }).result.copied, true);
    assert.match((backup as { result: { backupDir: string } }).result.backupDir, /backups[\\/]data-/);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test('previews and dry-runs the next notification without mutating outbox', async () => {
  const adapter = new SequenceAdapter([
    [event('one', 'first Agent post')],
    [event('one', 'first Agent post'), event('two', 'second Agent post', 'https://example.com/post?secret=1')],
  ]);

  await withController(async (controller) => {
    const { task } = await controller.createTask({
      sourceType: 'rss',
      target: 'https://example.com/feed.xml',
      keywords: ['Agent'],
      intervalMs: 60_000,
      notificationChannel: 'weixin',
    });
    await controller.runOnce(task.id);
    await controller.runOnce(task.id);

    const preview = await controller.previewNextNotification(task.id);
    assert.equal(preview.pendingCount, 1);
    assert.match(preview.preview?.notificationText ?? '', /Watchtower/);
    assert.doesNotMatch(preview.preview?.notificationText ?? '', /secret=1/);

    const sent = await controller.sendNextNotification(task.id);
    assert.equal(sent.sent, false);
    assert.equal(sent.blocked, false);
    assert.equal(sent.dryRun, true);
    assert.equal(sent.outboxMutated, false);
    assert.equal(sent.dryRunCommands?.length, 1);

    const after = await controller.recentEvents(task.id);
    assert.equal(after.outbox.length, 1);
    assert.equal(after.outbox[0]?.eventId, 'rss:two');
  }, { 'agent-reach:rss': adapter });
});

test('blocks notification send when task is not configured for WeChat', async () => {
  const adapter = new SequenceAdapter([
    [event('one', 'first Agent post')],
    [event('one', 'first Agent post'), event('two', 'second Agent post')],
  ]);

  await withController(async (controller) => {
    const { task } = await controller.createTask({
      sourceType: 'rss',
      target: 'https://example.com/feed.xml',
      keywords: ['Agent'],
      intervalMs: 60_000,
      notificationChannel: 'noop',
    });
    await controller.runOnce(task.id);
    await controller.runOnce(task.id);

    const sent = await controller.sendNextNotification(task.id);
    assert.equal(sent.blocked, true);
    assert.equal(sent.reason, 'notification_channel_not_weixin');
    assert.equal((await controller.recentEvents(task.id)).outbox.length, 1);
  }, { 'agent-reach:rss': adapter });
});

test('updates pending outbox notification snapshots when task notification changes', async () => {
  const adapter = new SequenceAdapter([
    [event('one', 'first Agent post')],
    [event('one', 'first Agent post'), event('two', 'second Agent post')],
  ]);

  await withController(async (controller) => {
    const { task } = await controller.createTask({
      sourceType: 'rss',
      target: 'https://example.com/feed.xml',
      keywords: ['Agent'],
      intervalMs: 60_000,
      notificationChannel: 'noop',
    });
    await controller.runOnce(task.id);
    await controller.runOnce(task.id);

    const before = await controller.recentEvents(task.id);
    assert.equal(before.outbox[0]?.notification?.channel, 'noop');

    await controller.updateTask({
      taskId: task.id,
      notificationChannel: 'weixin',
      notificationTarget: 'me',
      notificationTemplate: '{title}',
    });

    const after = await controller.recentEvents(task.id);
    assert.equal(after.outbox[0]?.notification?.channel, 'weixin');
    assert.equal(after.outbox[0]?.notification?.target, 'me');

    const sent = await controller.sendNextNotification(task.id);
    assert.equal(sent.blocked, false);
    assert.equal(sent.reason, 'dry_run');
  }, { 'agent-reach:rss': adapter });
});

test('real notification send remains disabled unless explicitly allowed', async () => {
  const adapter = new SequenceAdapter([
    [event('one', 'first Agent post')],
    [event('one', 'first Agent post'), event('two', 'second Agent post')],
  ]);

  await withController(async (controller) => {
    const { task } = await controller.createTask({
      sourceType: 'rss',
      target: 'https://example.com/feed.xml',
      keywords: ['Agent'],
      intervalMs: 60_000,
      notificationChannel: 'weixin',
    });
    await controller.runOnce(task.id);
    await controller.runOnce(task.id);

    const sent = await controller.sendNextNotification(task.id, { confirmRealSend: true });
    assert.equal(sent.blocked, true);
    assert.equal(sent.reason, 'real_send_disabled');
    assert.equal((await controller.recentEvents(task.id)).outbox.length, 1);
  }, { 'agent-reach:rss': adapter });
});

test('allowed real notification send removes only one outbox item', async () => {
  const adapter = new SequenceAdapter([
    [event('one', 'first Agent post')],
    [event('one', 'first Agent post'), event('two', 'second Agent post'), event('three', 'third Agent post')],
  ]);
  const port = new RecordingNotificationPort();

  await withController(async (controller) => {
    const { task } = await controller.createTask({
      sourceType: 'rss',
      target: 'https://example.com/feed.xml',
      keywords: ['Agent'],
      intervalMs: 60_000,
      notificationChannel: 'weixin',
    });
    await controller.runOnce(task.id);
    await controller.runOnce(task.id);

    const sent = await controller.sendNextNotification(task.id, { confirmRealSend: true });
    assert.equal(sent.sent, true);
    assert.equal(sent.result?.delivered, 1);
    assert.equal(port.items.length, 1);
    const after = await controller.recentEvents(task.id);
    assert.equal(after.outbox.length, 1);
    assert.equal(after.outbox[0]?.eventId, 'rss:three');
  }, { 'agent-reach:rss': adapter }, {
    notificationPort: port,
    allowRealNotifications: true,
    notificationEnv: { WATCHTOWER_WEIXIN_DRY_RUN: '0' },
  });
});

test('notification history includes failed delivery attempts', async () => {
  const adapter = new SequenceAdapter([
    [event('one', 'first Agent post')],
    [event('one', 'first Agent post'), event('two', 'second Agent post')],
  ]);
  const port = new RecordingNotificationPort();
  port.error = new Error('weixin unavailable');

  await withController(async (controller) => {
    const { task } = await controller.createTask({
      sourceType: 'rss',
      target: 'https://example.com/feed.xml',
      keywords: ['Agent'],
      intervalMs: 60_000,
      notificationChannel: 'weixin',
    });
    await controller.runOnce(task.id);
    await controller.runOnce(task.id);

    const sent = await controller.sendNextNotification(task.id, { confirmRealSend: true });
    const history = await controller.notificationHistory(task.id);
    const status = await controller.status(task.id);

    assert.equal(sent.sent, false);
    assert.equal(sent.reason, 'delivery_failed');
    assert.equal(history.notifications.length, 1);
    assert.equal(history.notifications[0]?.status, 'failed');
    assert.equal(history.notifications[0]?.title, 'second Agent post');
    assert.equal(history.notifications[0]?.source, 'rss');
    assert.equal(history.notifications[0]?.error, 'weixin unavailable');
    assert.equal(status.tasks[0]?.status.recentNotifications[0]?.status, 'failed');
  }, { 'agent-reach:rss': adapter }, {
    notificationPort: port,
    allowRealNotifications: true,
    notificationEnv: { WATCHTOWER_WEIXIN_DRY_RUN: '0' },
  });
});

test('rejects unsupported source types and unsafe source targets', async () => {
  await withController(async (controller) => {
    await assert.rejects(
      () => controller.createTask({
        sourceType: 'unknown-platform',
        target: 'AI',
      }),
      /Unsupported sourceType/,
    );

    await assert.rejects(
      () => controller.createTask({
        sourceType: 'rss',
        target: 'file:///C:/secret.xml',
      }),
      /http\/https/,
    );

    await assert.rejects(
      () => controller.createTask({
        sourceType: 'v2ex',
        target: 'not-a-v2ex-target',
      }),
      /hot, node:<name>, or an http\/https URL/,
    );

    await assert.rejects(
      () => controller.createTask({
        sourceType: 'github',
        target: 'ftp://example.com/repo',
      }),
      /target for github/,
    );

    await assert.rejects(
      () => controller.createTask({
        sourceType: 'youtube',
        target: 'https://example.com/video',
      }),
      /target for youtube/,
    );

    await assert.rejects(
      () => controller.createTask({
        sourceType: 'taobao',
        target: 'https://example.com/item',
      }),
      /target for taobao/,
    );

    await assert.rejects(
      () => controller.createTask({
        sourceType: 'xiaohongshu',
        target: 'note:https://www.xiaohongshu.com/explore/66abcdef1234567890abcdef?xsec_token=secret',
      }),
      /clean 24-character note id|xsec_token/,
    );
  });
});

test('rejects unsupported notification channels and oversized keywords', async () => {
  await withController(async (controller) => {
    await assert.rejects(
      () => controller.createTask({
        sourceType: 'rss',
        target: 'https://example.com/feed.xml',
        notificationChannel: 'email',
      }),
      /notificationChannel/,
    );

    await assert.rejects(
      () => controller.createTask({
        sourceType: 'rss',
        target: 'https://example.com/feed.xml',
        keywords: Array.from({ length: 21 }, (_, index) => `k${index}`),
      }),
      /at most 20/,
    );

    await assert.rejects(
      () => controller.createTask({
        sourceType: 'rss',
        target: 'https://example.com/feed.xml',
        quietHoursEnabled: true,
        quietHoursStart: '25:00',
      }),
      /quietHoursStart/,
    );

    await assert.rejects(
      () => controller.createTask({
        sourceType: 'rss',
        target: 'https://example.com/feed.xml',
        maxNotificationsPerHour: 101,
      }),
      /maxNotificationsPerHour/,
    );
  });
});

async function withController(
  fn: (controller: WatchtowerController) => Promise<void>,
  adapters: Record<string, SourceAdapter> = {},
  options: Partial<Omit<WatchtowerControllerOptions, 'dataDir' | 'adapters'>> = {},
): Promise<void> {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-mcp-test-'));
  try {
    await fn(new WatchtowerController({ dataDir, adapters, ...options }));
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
}

function event(id: string, title: string, url?: string): NormalizedEvent {
  return {
    eventId: `rss:${id}`,
    source: 'rss',
    sourceItemId: id,
    title,
    url,
    capturedAt: '2026-08-22T00:00:00.000Z',
  };
}

class SequenceAdapter implements SourceAdapter {
  private index = 0;

  constructor(private readonly batches: NormalizedEvent[][]) {}

  async fetch(_task: MonitorTask): Promise<NormalizedEvent[]> {
    const batch = this.batches[Math.min(this.index, this.batches.length - 1)] ?? [];
    this.index += 1;
    return batch;
  }
}

class TargetedSequenceAdapter implements SourceAdapter {
  private readonly indexes = new Map<string, number>();

  constructor(private readonly batchesByTarget: Record<string, NormalizedEvent[][]>) {}

  async fetch(task: MonitorTask): Promise<NormalizedEvent[]> {
    const batches = this.batchesByTarget[task.source.target] ?? [[]];
    const index = this.indexes.get(task.source.target) ?? 0;
    this.indexes.set(task.source.target, index + 1);
    return batches[Math.min(index, batches.length - 1)] ?? [];
  }
}

class RecordingNotificationPort implements NotificationPort {
  readonly items: OutboxItem[] = [];
  error?: Error;

  async send(items: OutboxItem[]): Promise<void> {
    if (this.error) throw this.error;
    this.items.push(...items);
  }
}

class FakeAiReviewer implements AiReviewer {
  readonly calls: AiReviewItem[][] = [];

  async review(items: AiReviewItem[]) {
    this.calls.push(items);
    return items.map(({ item }) => ({
      itemId: item.id,
      approved: true,
      reason: 'test approval',
    }));
  }
}
