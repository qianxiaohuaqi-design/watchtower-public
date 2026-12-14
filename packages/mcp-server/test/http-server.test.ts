import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { MonitorTask, NormalizedEvent, SourceAdapter } from '@watchtower-mcp/core';
import { createWatchtowerHttpServer } from '../src/http-server.js';
import { AsyncOperationQueue } from '../src/operation-queue.js';
import { WatchtowerController } from '../src/controller.js';
import { WatchtowerWorker } from '../src/worker.js';

test('serves health, static admin, and task APIs', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const backupRoot = await mkdtemp(join(tmpdir(), 'watchtower-http-backups-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  const controller = new WatchtowerController({
    dataDir,
    backupRoot,
    adapters: { 'agent-reach:v2ex': new FakeSourceAdapter([event('one', 'AI smoke')]) },
  });
  const server = createWatchtowerHttpServer({ dataDir, staticDir, controller });

  try {
    const baseUrl = await listen(server);
    const health = await getJson(`${baseUrl}/api/health`);
    assert.equal(health.ok, true);
    assert.equal(health.worker.running, false);
    assert.match(await getText(`${baseUrl}/`), /Watchtower/);

    await mkdir(join(staticDir, 'unprompted'), { recursive: true });
    await writeFile(join(staticDir, 'unprompted', 'index.html'), '<h1>Unprompted</h1>');
    await writeFile(join(staticDir, 'unprompted', 'topics.json'), '{"test":true}');
    assert.match(await getText(`${baseUrl}/unprompted`), /Unprompted/);
    assert.match(await getText(`${baseUrl}/unprompted/`), /Unprompted/);
    const jsonRes = await fetch(`${baseUrl}/unprompted/topics.json`);
    assert.equal(jsonRes.headers.get('content-type'), 'application/json; charset=utf-8');

    const created = await postJson(`${baseUrl}/api/tasks`, {
      sourceType: 'v2ex',
      target: 'hot',
      keywords: ['AI'],
      intervalMs: 60_000,
    });
    assert.equal(created.created, true);
    assert.equal(created.task.profile, 'test');

    const tasks = await getJson(`${baseUrl}/api/tasks`);
    assert.equal(tasks.tasks.length, 1);
    assert.equal(tasks.tasks[0].enabled, true);
    assert.equal(tasks.tasks[0].profile, 'test');

    const updated = await fetch(`${baseUrl}/api/tasks/${encodeURIComponent(tasks.tasks[0].id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profile: 'production' }),
    });
    assert.equal(updated.status, 200);
    const updatedBody = await updated.json() as { task: MonitorTask };
    assert.equal(updatedBody.task.profile, 'production');

    const run = await postJson(`${baseUrl}/api/tasks/${encodeURIComponent(tasks.tasks[0].id)}/run`, {});
    assert.equal(run.result.status, 'ok');

    const runs = await getJson(`${baseUrl}/api/tasks/${encodeURIComponent(tasks.tasks[0].id)}/runs`);
    assert.equal(runs.runs.length, 1);
    assert.equal(runs.runs[0].status, 'ok');

    const notifications = await getJson(`${baseUrl}/api/tasks/${encodeURIComponent(tasks.tasks[0].id)}/notifications-history`);
    assert.equal(notifications.taskId, tasks.tasks[0].id);
    assert.deepEqual(notifications.notifications, []);

    const preview = await getJson(`${baseUrl}/api/tasks/${encodeURIComponent(tasks.tasks[0].id)}/notifications/preview-next`);
    assert.equal(preview.taskId, tasks.tasks[0].id);
    assert.equal(preview.reason, 'outbox_empty');

    const dryRun = await postJson(`${baseUrl}/api/tasks/${encodeURIComponent(tasks.tasks[0].id)}/notifications/send-next`, {});
    assert.equal(dryRun.blocked, true);
    assert.equal(dryRun.reason, 'outbox_empty');

    const review = await postJson(`${baseUrl}/api/review/run`, {});
    assert.equal(review.result.reviewed, 0);

    const modelConfig = await postJson(`${baseUrl}/api/ai-model-configs`, {
      name: 'DeepSeek',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKeyEnv: 'WATCHTOWER_DEEPSEEK_API_KEY',
      models: ['deepseek-chat'],
    });
    assert.equal(modelConfig.created, true);
    const modelConfigs = await getJson(`${baseUrl}/api/ai-model-configs`);
    assert.equal(modelConfigs.modelConfigs.length, 1);

    const reviewTask = await postJson(`${baseUrl}/api/ai-review-tasks`, {
      name: '审核任务',
      taskIds: [tasks.tasks[0].id],
      provider: 'custom_api',
      modelConfigId: modelConfig.modelConfig.id,
      model: 'deepseek-chat',
    });
    assert.equal(reviewTask.reviewTask.modelConfigId, modelConfig.modelConfig.id);
    const deletedReviewTask = await postJson(`${baseUrl}/api/ai-review-tasks/${encodeURIComponent(reviewTask.reviewTask.id)}/delete`, { confirmDelete: true });
    assert.equal(deletedReviewTask.deleted, true);
    const reviewTasksAfterDelete = await getJson(`${baseUrl}/api/ai-review-tasks`);
    assert.equal(reviewTasksAfterDelete.reviewTasks.length, 0);

    const emptyModelConfig = await postJson(`${baseUrl}/api/ai-model-configs`, {
      name: 'Local Ollama',
      provider: 'ollama',
      baseUrl: 'http://127.0.0.1:11434',
      models: [],
    });
    assert.equal(emptyModelConfig.created, true);
    assert.deepEqual(emptyModelConfig.modelConfig.models, []);

    const backup = await postJson(`${baseUrl}/api/backup`, {});
    assert.equal(backup.result.copied, true);
    assert.match(backup.result.backupDir, /watchtower-http-backups-[^\\/]+[\\/]watchtower-http-data-/);

    const changedAfterBackup = await fetch(`${baseUrl}/api/tasks/${encodeURIComponent(tasks.tasks[0].id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profile: 'test' }),
    });
    assert.equal(changedAfterBackup.status, 200);
    const restore = await postJson(`${baseUrl}/api/restore`, { backupDir: backup.result.backupDir, confirmRestore: true });
    assert.equal(restore.result.restored, true);
    assert.ok(restore.result.preRestoreBackupDir);
    const restoredTasks = await getJson(`${baseUrl}/api/tasks`);
    assert.equal(restoredTasks.tasks[0].profile, 'production');

    const cleared = await postJson(`${baseUrl}/api/tasks/${encodeURIComponent(tasks.tasks[0].id)}/clear-outbox`, { confirmClear: true });
    assert.equal(cleared.cleared, 0);

    const paused = await postJson(`${baseUrl}/api/tasks/${encodeURIComponent(tasks.tasks[0].id)}/pause`, {});
    assert.equal(paused.task.enabled, false);

    const resumed = await postJson(`${baseUrl}/api/tasks/${encodeURIComponent(tasks.tasks[0].id)}/resume`, {});
    assert.equal(resumed.task.enabled, true);
  } finally {
    await close(server);
    await rm(dataDir, { recursive: true, force: true });
    await rm(backupRoot, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
  }
});

test('fetches OpenAI-compatible model lists without storing API keys', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  const seenRequests: string[] = [];
  const seenBodies: Array<Record<string, unknown>> = [];
  const originalKey = process.env.WATCHTOWER_PERSONA_TEST_KEY;
  process.env.WATCHTOWER_PERSONA_TEST_KEY = 'test-secret';
  const modelApi = createServer(async (request, response) => {
    seenRequests.push(request.url ?? '');
    assert.equal(request.headers.authorization, 'Bearer test-secret');
    if (request.url === '/v1/models') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ data: [{ id: 'deepseek-chat' }, { id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }] }));
      return;
    }
    if (request.url === '/v1/chat/completions') {
      let body = '';
      for await (const chunk of request) body += chunk;
      const parsed = JSON.parse(body);
      seenBodies.push(parsed);
      assert.equal(parsed.model, 'deepseek-chat');
      const content = JSON.stringify(parsed.messages ?? []);
      response.writeHead(200, { 'content-type': 'application/json' });
      if (content.includes('截断重试测试') && content.includes('第 1/1 段')) {
        response.end(JSON.stringify({
          choices: [{
            finish_reason: 'length',
            message: { content: '', reasoning_content: '思考内容耗尽输出预算' },
          }],
        }));
        return;
      }
      response.end(JSON.stringify({
        choices: [{
          message: {
            content: content.includes('数组内容翻译测试')
              ? [{ type: 'text', text: '# SOUL\n\n数组翻译结果' }]
              : content.includes('思考泄漏翻译测试')
              ? '我们需要翻译 SOUL.md，第 1/1 段。用户要求只输出翻译后的正文，不输出解释。\n<translation>\n# SOUL\n\n干净译文\n</translation>'
              : content.includes('思考标签翻译测试')
              ? '<think>这里是模型内部分析，不应该写入文本框。</think>\n<translation>\n# SOUL\n\n标签已清理\n</translation>'
              : content.includes('第 1/2 段')
              ? '# SOUL\n\n已翻译第一段'
              : content.includes('第 2/2 段')
              ? '已翻译第二段\n\n## 角色卡元数据\n作者：tester'
              : content.includes('第 1.1/1 段')
              ? '截断重试前半'
              : content.includes('第 1.2/1 段')
              ? '截断重试后半'
              : content.includes('空内容翻译测试')
              ? ''
              : content.includes('纯文本翻译测试')
              ? '# SOUL\n\n纯文本翻译结果'
              : content.includes('只输出 JSON')
              ? JSON.stringify({ soul: '# SOUL\n\n整理后人设', agents: '# AGENTS\n\n工具规则', user: '# USER\n\n用户偏好' })
              : content.includes('quiet character')
              ? '# SOUL\n\n安静的角色'
              : 'OK',
          },
        }],
      }));
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: 'not found' }));
  });
  const server = createWatchtowerHttpServer({ dataDir, staticDir });

  try {
    const [baseUrl, modelBaseUrl] = await Promise.all([listen(server), listen(modelApi)]);
    const fetched = await postJson(`${baseUrl}/api/ai-model-configs/fetch-models`, {
      provider: 'openai_compatible',
      baseUrl: `${modelBaseUrl}/v1`,
      apiKey: 'test-secret',
    });
    assert.deepEqual(fetched.models, ['deepseek-chat', 'deepseek-reasoner']);
    assert.equal(fetched.count, 2);
    assert.match(fetched.requestUrl, /\/v1\/models$/);

    const tested = await postJson(`${baseUrl}/api/ai-model-configs/test-model`, {
      provider: 'openai_compatible',
      baseUrl: `${modelBaseUrl}/v1`,
      apiKey: 'test-secret',
      model: 'deepseek-chat',
    });
    assert.equal(tested.ok, true);
    assert.equal(tested.model, 'deepseek-chat');
    assert.equal(tested.sampleText, 'OK');
    assert.match(tested.requestUrl, /\/v1\/chat\/completions$/);

    const saved = await postJson(`${baseUrl}/api/ai-model-configs`, {
      name: 'DeepSeek fetched',
      provider: 'openai_compatible',
      baseUrl: `${modelBaseUrl}/v1`,
      apiKeyEnv: 'WATCHTOWER_PERSONA_TEST_KEY',
      models: fetched.models,
    });
    assert.equal(saved.modelConfig.apiKeyEnv, 'WATCHTOWER_PERSONA_TEST_KEY');
    assert.equal(saved.modelConfig.models.length, 2);

    const organized = await postJson(`${baseUrl}/api/personas/organize-card`, {
      modelConfigId: saved.modelConfig.id,
      model: 'deepseek-chat',
      cardJson: JSON.stringify({ name: 'Nikto', description: 'quiet character' }),
    });
    assert.match(organized.files.soul, /整理后人设/);
    assert.match(organized.files.agents, /工具规则/);
    assert.match(organized.files.user, /用户偏好/);

    const localKeyConfig = await postJson(`${baseUrl}/api/ai-model-configs`, {
      name: 'DeepSeek local key',
      provider: 'openai_compatible',
      baseUrl: `${modelBaseUrl}/v1`,
      models: ['deepseek-chat'],
    });
    assert.equal(localKeyConfig.modelConfig.apiKeyEnv, undefined);
    const organizedWithLocalKey = await postJson(`${baseUrl}/api/personas/organize-card`, {
      modelConfigId: localKeyConfig.modelConfig.id,
      model: 'deepseek-chat',
      apiKey: 'test-secret',
      cardJson: JSON.stringify({ name: 'Nikto', description: 'quiet character' }),
    });
    assert.match(organizedWithLocalKey.files.soul, /整理后人设/);

    const translatedWithLocalKey = await postJson(`${baseUrl}/api/personas/translate`, {
      modelConfigId: localKeyConfig.modelConfig.id,
      model: 'deepseek-chat',
      apiKey: 'test-secret',
      targetLanguage: '中文',
      soul: '# SOUL\n\nquiet character',
    });
    assert.match(translatedWithLocalKey.files.soul, /安静的角色/);
    assert.equal(translatedWithLocalKey.targetLanguage, '中文');

    const translatedPlainText = await postJson(`${baseUrl}/api/personas/translate`, {
      modelConfigId: localKeyConfig.modelConfig.id,
      model: 'deepseek-chat',
      apiKey: 'test-secret',
      targetLanguage: '中文',
      targetFile: 'soul',
      soul: '# SOUL\n\n纯文本翻译测试',
      agents: '# AGENTS\n\nKeep this untouched.',
    });
    assert.equal(translatedPlainText.files.soul, '# SOUL\n\n纯文本翻译结果');
    assert.equal(translatedPlainText.files.agents, '# AGENTS\n\nKeep this untouched.');
    assert.equal(translatedPlainText.targetFile, 'soul');

    const translatedArrayContent = await postJson(`${baseUrl}/api/personas/translate`, {
      modelConfigId: localKeyConfig.modelConfig.id,
      model: 'deepseek-chat',
      apiKey: 'test-secret',
      targetLanguage: '中文',
      targetFile: 'soul',
      soul: '# SOUL\n\n数组内容翻译测试',
    });
    assert.equal(translatedArrayContent.files.soul, '# SOUL\n\n数组翻译结果');

    const translatedWithoutReasoning = await postJson(`${baseUrl}/api/personas/translate`, {
      modelConfigId: localKeyConfig.modelConfig.id,
      model: 'deepseek-chat',
      apiKey: 'test-secret',
      targetLanguage: '中文',
      targetFile: 'soul',
      soul: '# SOUL\n\n思考泄漏翻译测试',
    });
    assert.equal(translatedWithoutReasoning.files.soul, '# SOUL\n\n干净译文');

    const translatedWithoutThinkTags = await postJson(`${baseUrl}/api/personas/translate`, {
      modelConfigId: localKeyConfig.modelConfig.id,
      model: 'deepseek-chat',
      apiKey: 'test-secret',
      targetLanguage: '中文',
      targetFile: 'soul',
      soul: '# SOUL\n\n思考标签翻译测试',
    });
    assert.equal(translatedWithoutThinkTags.files.soul, '# SOUL\n\n标签已清理');

    const translatedLongText = await postJson(`${baseUrl}/api/personas/translate`, {
      modelConfigId: localKeyConfig.modelConfig.id,
      model: 'deepseek-chat',
      apiKey: 'test-secret',
      targetLanguage: '中文',
      targetFile: 'soul',
      soul: `${'# SOUL\n\n长文本翻译第一段\n'.padEnd(1700, 'a')}\n\n${'长文本翻译第二段\n'.padEnd(1700, 'b')}`,
      agents: '# AGENTS\n\nKeep this untouched.',
    });
    assert.equal(translatedLongText.files.soul, '# SOUL\n\n已翻译第一段\n\n已翻译第二段\n\n## 角色卡元数据\n作者：tester');
    assert.equal(translatedLongText.files.agents, '# AGENTS\n\nKeep this untouched.');

    const translatedWithCustomSettings = await postJson(`${baseUrl}/api/personas/translate`, {
      modelConfigId: localKeyConfig.modelConfig.id,
      model: 'deepseek-chat',
      apiKey: 'test-secret',
      targetLanguage: '中文',
      targetFile: 'soul',
      soul: '# SOUL\n\n纯文本翻译测试',
      chunkChars: 600,
      timeoutSeconds: 45,
      maxTokens: 12000,
      retryOnLength: false,
    });
    assert.equal(translatedWithCustomSettings.files.soul, '# SOUL\n\n纯文本翻译结果');
    assert.equal(seenBodies.at(-1)?.max_tokens, 12000);

    const translatedAfterLengthRetry = await postJson(`${baseUrl}/api/personas/translate`, {
      modelConfigId: localKeyConfig.modelConfig.id,
      model: 'deepseek-chat',
      apiKey: 'test-secret',
      targetLanguage: '中文',
      targetFile: 'soul',
      soul: '截断重试测试'.padEnd(1200, 'x'),
      chunkChars: 1800,
      retryOnLength: true,
    });
    assert.equal(translatedAfterLengthRetry.files.soul, '截断重试前半\n\n截断重试后半');

    const emptyResponse = await fetch(`${baseUrl}/api/personas/translate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        modelConfigId: localKeyConfig.modelConfig.id,
        model: 'deepseek-chat',
        apiKey: 'test-secret',
        targetLanguage: '中文',
        targetFile: 'soul',
        soul: '# SOUL\n\n空内容翻译测试',
      }),
    });
    assert.equal(emptyResponse.status, 500);
    assert.match(await emptyResponse.text(), /AI 翻译人设返回为空/);

    assert.deepEqual(seenRequests, ['/v1/models', ...Array(15).fill('/v1/chat/completions')]);
    const auditText = await readFile(join(dataDir, 'audit.log.jsonl'), 'utf8');
    assert.match(auditText, /ai_model_config.fetch_models/);
    assert.match(auditText, /ai_model_config.test_model/);
    assert.doesNotMatch(auditText, /test-secret/);
    assert.doesNotMatch(auditText, /sampleText/);
    assert.doesNotMatch(auditText, /quiet character/);
  } finally {
    await close(server);
    await close(modelApi);
    if (originalKey === undefined) delete process.env.WATCHTOWER_PERSONA_TEST_KEY;
    else process.env.WATCHTOWER_PERSONA_TEST_KEY = originalKey;
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
  }
});

test('manages persona drafts without writing OpenClaw files', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  const openClawWorkspaceDir = await mkdtemp(join(tmpdir(), 'watchtower-openclaw-workspace-'));
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  await writeFile(join(openClawWorkspaceDir, 'SOUL.md'), '# Existing SOUL\n\nKeep this file untouched.');
  const server = createWatchtowerHttpServer({ dataDir, staticDir, openClawWorkspaceDir });

  try {
    const baseUrl = await listen(server);
    const before = await getJson(`${baseUrl}/api/personas`);
    assert.match(before.openClawSoul, /Existing SOUL/);
    assert.equal(before.personas.length, 0);

    const saved = await postJson(`${baseUrl}/api/personas`, {
      id: 'wechat-soft',
      name: '微信温和版',
      description: '短回复',
      soul: '# SOUL\n\n温和、简短、可靠。',
    });
    assert.equal(saved.created, true);
    assert.equal(saved.persona.id, 'wechat-soft');

    const activated = await postJson(`${baseUrl}/api/personas/wechat-soft/activate`, {});
    assert.equal(activated.activePersonaId, 'wechat-soft');

    const exported = await getJson(`${baseUrl}/api/personas/wechat-soft/export-soul`);
    assert.match(exported.soul, /温和/);
    const exportedFiles = await getJson(`${baseUrl}/api/personas/wechat-soft/export-files`);
    assert.equal(exportedFiles.files['SOUL.md'], '# SOUL\n\n温和、简短、可靠。');
    assert.equal(exportedFiles.files['AGENTS.md'], undefined);
    assert.equal(exportedFiles.files['USER.md'], undefined);
    const noId = await postJson(`${baseUrl}/api/personas`, {
      name: '纯中文人设',
      soul: '# SOUL\n\n不要因为中文名生成随机 ID。',
    });
    const noIdAgain = await postJson(`${baseUrl}/api/personas`, {
      name: '纯中文人设',
      soul: '# SOUL\n\n稳定更新同一个草稿。',
    });
    assert.equal(noIdAgain.persona.id, noId.persona.id);
    assert.equal(noIdAgain.created, false);
    assert.equal(await getText(`${baseUrl}/`), '<h1>Watchtower</h1>');
  } finally {
    await close(server);
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
    await rm(openClawWorkspaceDir, { recursive: true, force: true });
  }
});

test('optional web auth protects APIs when token is configured', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  const server = createWatchtowerHttpServer({ dataDir, staticDir, authToken: 'secret-token' });

  try {
    const baseUrl = await listen(server);
    assert.equal((await getText(`${baseUrl}/`)), '<h1>Watchtower</h1>');

    const status = await getJson(`${baseUrl}/api/auth/status`);
    assert.equal(status.required, true);
    assert.equal(status.authenticated, false);

    const denied = await fetch(`${baseUrl}/api/tasks`);
    assert.equal(denied.status, 401);
    const configDenied = await fetch(`${baseUrl}/api/config`);
    assert.equal(configDenied.status, 401);

    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'wrong' }),
    });
    assert.equal(badLogin.status, 401);

    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'secret-token' }),
    });
    assert.equal(login.status, 200);
    const loginBody = await login.json() as any;
    assert.match(loginBody.csrfToken, /^[a-f0-9]{64}$/);
    const cookie = login.headers.get('set-cookie') ?? '';
    assert.match(cookie, /watchtower_session=/);
    assert.match(cookie, /HttpOnly/);

    const withCookie = await getJson(`${baseUrl}/api/tasks`, { cookie });
    assert.deepEqual(withCookie.tasks, []);
    const authenticatedStatus = await getJson(`${baseUrl}/api/auth/status`, { cookie });
    assert.equal(authenticatedStatus.authenticated, true);
    assert.equal(authenticatedStatus.csrfToken, loginBody.csrfToken);

    const withBearer = await getJson(`${baseUrl}/api/health`, { authorization: 'Bearer secret-token' });
    assert.equal(withBearer.ok, true);
    assert.equal(withBearer.authRequired, true);
    assert.equal(withBearer.worker.running, false);

    const config = await getJson(`${baseUrl}/api/config`, { authorization: 'Bearer secret-token' });
    assert.equal(config.config.authRequired, true);
    assert.equal(config.config.allowRealNotifications, false);
    assert.equal('token' in config.config, false);
  } finally {
    await close(server);
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
  }
});

test('auth cookie is marked Secure behind an HTTPS proxy', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  const server = createWatchtowerHttpServer({ dataDir, staticDir, authToken: 'secret-token' });

  try {
    const baseUrl = await listen(server);
    const httpsOrigin = baseUrl.replace('http://', 'https://');
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: httpsOrigin, 'x-forwarded-proto': 'https' },
      body: JSON.stringify({ token: 'secret-token' }),
    });
    assert.equal(login.status, 200);
    assert.match(login.headers.get('set-cookie') ?? '', /;\s*Secure/);
  } finally {
    await close(server);
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
  }
});

test('rate limits repeated web login attempts', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  const server = createWatchtowerHttpServer({ dataDir, staticDir, authToken: 'secret-token' });

  try {
    const baseUrl = await listen(server);
    for (let index = 0; index < 10; index += 1) {
      const response = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.8' },
        body: JSON.stringify({ token: 'wrong' }),
      });
      assert.equal(response.status, 401);
    }

    const limited = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.8' },
      body: JSON.stringify({ token: 'secret-token' }),
    });
    assert.equal(limited.status, 429);
    assert.match(await limited.text(), /登录尝试过多/);

    const auditText = await readFile(join(dataDir, 'audit.log.jsonl'), 'utf8');
    assert.match(auditText, /rate_limited/);
    assert.doesNotMatch(auditText, /secret-token/);
  } finally {
    await close(server);
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
  }
});

test('records sanitized audit log entries for mutating HTTP actions', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  const server = createWatchtowerHttpServer({ dataDir, staticDir, authToken: 'secret-token' });

  try {
    const baseUrl = await listen(server);
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'secret-token' }),
    });
    const loginBody = await login.json() as any;
    const cookie = login.headers.get('set-cookie') ?? '';
    const browserHeaders = { cookie, origin: baseUrl, 'x-watchtower-csrf': loginBody.csrfToken };

    const created = await postJson(`${baseUrl}/api/tasks`, {
      sourceType: 'v2ex',
      target: 'hot',
      keywords: ['AI'],
      intervalMs: 60_000,
    }, browserHeaders);
    const taskId = created.task.id;
    await postJson(`${baseUrl}/api/tasks/${encodeURIComponent(taskId)}/pause`, {}, browserHeaders);
    await postJson(`${baseUrl}/api/tasks/${encodeURIComponent(taskId)}/clear-outbox`, { confirmClear: true }, browserHeaders);
    await postJson(`${baseUrl}/api/tasks/${encodeURIComponent(taskId)}/delete`, { confirmDelete: true }, browserHeaders);

    const auditText = await readFile(join(dataDir, 'audit.log.jsonl'), 'utf8');
    assert.match(auditText, /"action":"auth.login"/);
    assert.match(auditText, /"action":"task.create"/);
    assert.match(auditText, /"action":"task.pause"/);
    assert.match(auditText, /"action":"task.clear_outbox"/);
    assert.match(auditText, /"action":"task.delete"/);
    assert.doesNotMatch(auditText, /secret-token/);

    const auditApi = await getJson(`${baseUrl}/api/audit?limit=10`, { cookie });
    assert.ok(auditApi.entries.length >= 3);
    const deleteEntry = auditApi.entries.find((e: any) => e.action === 'task.delete');
    assert.ok(deleteEntry);
    assert.ok(deleteEntry.id);
    assert.ok(deleteEntry.snapshot?.previousTask);

    const rollbackRes = await postJson(`${baseUrl}/api/audit/rollback`, { auditId: deleteEntry.id }, browserHeaders);
    assert.equal(rollbackRes.ok, true);
    assert.match(rollbackRes.message, /还原为历史配置/);

    const restoredTasks = await getJson(`${baseUrl}/api/tasks`, { cookie });
    const restoredTask = restoredTasks.tasks.find((t: any) => t.id === taskId);
    assert.ok(restoredTask);
  } finally {
    await close(server);
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
  }
});

test('rejects cross-site browser mutations when Origin does not match Host', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  const server = createWatchtowerHttpServer({ dataDir, staticDir, authToken: 'secret-token' });

  try {
    const baseUrl = await listen(server);
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ token: 'secret-token' }),
    });
    assert.equal(login.status, 200);
    const loginBody = await login.json() as any;
    const cookie = login.headers.get('set-cookie') ?? '';

    const denied = await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, origin: 'https://evil.example' },
      body: JSON.stringify({
        sourceType: 'v2ex',
        target: 'hot',
        keywords: ['AI'],
        intervalMs: 60_000,
      }),
    });
    assert.equal(denied.status, 403);
    assert.match(await denied.text(), /跨站请求被拒绝/);

    const allowed = await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, origin: baseUrl, 'x-watchtower-csrf': loginBody.csrfToken },
      body: JSON.stringify({
        sourceType: 'v2ex',
        target: 'hot',
        keywords: ['AI'],
        intervalMs: 60_000,
      }),
    });
    assert.equal(allowed.status, 201);
  } finally {
    await close(server);
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
  }
});

test('rejects session cookie mutations without browser origin evidence', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  const server = createWatchtowerHttpServer({ dataDir, staticDir, authToken: 'secret-token' });

  try {
    const baseUrl = await listen(server);
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ token: 'secret-token' }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie') ?? '';

    const denied = await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        sourceType: 'v2ex',
        target: 'hot',
        keywords: ['AI'],
        intervalMs: 60_000,
      }),
    });
    assert.equal(denied.status, 403);
    assert.match(await denied.text(), /跨站请求被拒绝/);
  } finally {
    await close(server);
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
  }
});

test('rejects same-origin session cookie mutations without CSRF token', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  const server = createWatchtowerHttpServer({ dataDir, staticDir, authToken: 'secret-token' });

  try {
    const baseUrl = await listen(server);
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ token: 'secret-token' }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie') ?? '';

    const denied = await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, origin: baseUrl },
      body: JSON.stringify({
        sourceType: 'v2ex',
        target: 'hot',
        keywords: ['AI'],
        intervalMs: 60_000,
      }),
    });
    assert.equal(denied.status, 403);
    assert.match(await denied.text(), /跨站请求被拒绝/);
  } finally {
    await close(server);
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
  }
});

test('optional Host allowlist rejects unexpected admin hosts', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  const server = createWatchtowerHttpServer({ dataDir, staticDir, allowedHosts: ['watchtower.local'] });

  try {
    const baseUrl = await listen(server);
    const denied = await rawGet(`${baseUrl}/api/health`, { host: 'evil.example' });
    assert.equal(denied.status, 403);
    assert.match(denied.body, /Host is not allowed/);

    const allowed = await rawGet(`${baseUrl}/api/health`, { host: 'watchtower.local' });
    assert.equal(allowed.status, 200);
  } finally {
    await close(server);
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
  }
});

test('HTTP mutating APIs wait behind the shared operation queue', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  const operationQueue = new AsyncOperationQueue();
  let releaseQueue!: () => void;
  const blocker = operationQueue.run(() => new Promise<void>((resolve) => {
    releaseQueue = resolve;
  }));
  const server = createWatchtowerHttpServer({ dataDir, staticDir, operationQueue });

  try {
    const baseUrl = await listen(server);
    const createTask = fetch(`${baseUrl}/api/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sourceType: 'v2ex',
        target: 'hot',
        keywords: ['AI'],
        intervalMs: 60_000,
      }),
    });

    const early = await Promise.race([
      createTask.then(() => 'completed'),
      wait(25).then(() => 'waiting'),
    ]);
    assert.equal(early, 'waiting');

    releaseQueue();
    await blocker;
    const response = await createTask;
    assert.equal(response.status, 201);
  } finally {
    releaseQueue?.();
    await blocker.catch(() => {});
    await close(server);
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
  }
});

test('health reports worker polling status and last check summary', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  const controller = new WatchtowerController({
    dataDir,
    adapters: { 'agent-reach:v2ex': new FakeSourceAdapter([event('one', 'AI smoke')]) },
  });
  const worker = new WatchtowerWorker({
    dataDir,
    adapters: { 'agent-reach:v2ex': new FakeSourceAdapter([event('one', 'AI smoke')]) },
    now: () => new Date('2026-08-26T00:00:00.000Z'),
  });
  const server = createWatchtowerHttpServer({ dataDir, staticDir, controller, worker });

  try {
    await controller.createTask({
      sourceType: 'v2ex',
      target: 'hot',
      keywords: ['AI'],
      intervalMs: 60_000,
    });
    await worker.runDueOnce();
    const baseUrl = await listen(server);
    const health = await getJson(`${baseUrl}/api/health`);
    assert.equal(health.worker.running, false);
    assert.equal(health.worker.lastCheck.checkedAt, '2026-08-26T00:00:00.000Z');
    assert.equal(health.worker.lastCheck.dueTaskCount, 1);
    assert.equal(health.worker.lastCheck.errorCount, 0);
  } finally {
    await close(server);
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
  }
});

test('imports character card JSON as an editable persona draft', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  const server = createWatchtowerHttpServer({ dataDir, staticDir });

  try {
    const baseUrl = await listen(server);
    const imported = await postJson(`${baseUrl}/api/personas/import-card`, {
      cardJson: JSON.stringify({
        spec: 'chara_card_v2',
        data: {
          name: '海盐助手',
          description: '适合微信短对话。',
          personality: '温和、简洁、可靠。',
          scenario: '通过微信帮助用户聊天和管理 Watchtower。',
          first_mes: '我在。',
          mes_example: '<START>\n用户：今天任务怎样？\n助手：我帮你看一下。',
          system_prompt: '默认中文回复。',
        },
      }),
    });
    assert.equal(imported.created, true);
    assert.match(imported.persona.id, /^persona-/);
    assert.equal(imported.persona.name, '海盐助手');
    assert.match(imported.persona.soul, /温和、简洁、可靠/);
    assert.doesNotMatch(imported.persona.soul, /人设卡草稿/);
    assert.match(imported.persona.soul, /^# SOUL\.md\n/);
    assert.doesNotMatch(imported.persona.soul, /Watchtower 边界/);
    assert.equal(imported.persona.characterCardSourceName, '海盐助手');

    const exported = await getJson(`${baseUrl}/api/personas/${encodeURIComponent(imported.persona.id)}/export-soul`);
    assert.match(exported.soul, /默认中文回复/);

    const auditText = await readFile(join(dataDir, 'audit.log.jsonl'), 'utf8');
    assert.match(auditText, /persona.import_card/);
    assert.doesNotMatch(auditText, /今天任务怎样/);
  } finally {
    await close(server);
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
  }
});

test('imports character cards with long descriptions into SOUL without using the full text as the persona note', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  const server = createWatchtowerHttpServer({ dataDir, staticDir });

  try {
    const baseUrl = await listen(server);
    const longDescription = `${'长设定'.repeat(1200)}\n完整描述结尾标记`;
    const imported = await postJson(`${baseUrl}/api/personas/import-card`, {
      cardJson: JSON.stringify({
        spec: 'chara_card_v2',
        data: {
          name: 'Nikto',
          description: longDescription,
        },
      }),
    });

    assert.equal(imported.created, true);
    assert.equal(imported.persona.name, 'Nikto');
    assert.equal(imported.persona.description, undefined);
    assert.match(imported.persona.soul, /完整描述结尾标记/);

    const rendered = await postJson(`${baseUrl}/api/personas/render-card`, {
      cardJson: JSON.stringify({ name: 'Nikto Preview', description: longDescription }),
      personaName: '尼克托中文卡',
      fileName: '01nikto.json',
    });
    assert.equal(rendered.description, undefined);
    assert.equal(rendered.fileName, '01nikto.json');
    assert.match(rendered.soul, /^# SOUL\.md - 尼克托中文卡\n/);
    assert.match(rendered.soul, /完整描述结尾标记/);

    const savedWithCardSource = await postJson(`${baseUrl}/api/personas`, {
      name: 'Nikto saved',
      soul: rendered.soul,
      characterCardJson: rendered.cardJson,
      characterCardFileName: rendered.fileName,
      characterCardSourceName: rendered.sourceName,
    });
    assert.equal(savedWithCardSource.persona.characterCardFileName, '01nikto.json');
    assert.equal(savedWithCardSource.persona.characterCardSourceName, 'Nikto Preview');
    assert.match(savedWithCardSource.persona.characterCardJson, /完整描述结尾标记/);
  } finally {
    await close(server);
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
  }
});

test('renders SillyTavern V2 metadata, greetings, and lorebook fields', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  const server = createWatchtowerHttpServer({ dataDir, staticDir });

  try {
    const baseUrl = await listen(server);
    const entries = Array.from({ length: 22 }, (_, index) => ({
      keys: [`key-${index + 1}`],
      content: `lore content ${index + 1}`,
      comment: `lore note ${index + 1}`,
      enabled: index !== 1,
    }));
    const rendered = await postJson(`${baseUrl}/api/personas/render-card`, {
      personaName: '完整 V2 测试',
      cardJson: JSON.stringify({
        spec: 'chara_card_v2',
        data: {
          name: 'V2 Bot',
          description: '角色简介',
          personality: '稳重但有幽默感。',
          scenario: '在微信里陪用户处理监控提醒。',
          first_mes: '我已经在线。',
          mes_example: '<START>\n用户：查一下任务\nV2 Bot：我来查。',
          creator_notes: '这些备注用于导入时参考。',
          system_prompt: '默认使用中文。',
          post_history_instructions: '长期记住用户不喜欢刷屏。',
          alternate_greetings: ['晚上好。', '我回来了。'],
          creator: 'tester',
          character_version: '2.0.1',
          tags: ['wechat', 'watchtower'],
          character_book: {
            name: '记忆书',
            description: '重要背景',
            entries,
          },
        },
      }),
    });

    assert.match(rendered.soul, /^# SOUL\.md - 完整 V2 测试\n/);
    assert.match(rendered.soul, /角色名：V2 Bot/);
    assert.match(rendered.soul, /## 备用开场白/);
    assert.match(rendered.soul, /1\. 晚上好。/);
    assert.match(rendered.soul, /## 作者备注/);
    assert.match(rendered.soul, /这些备注用于导入时参考。/);
    assert.match(rendered.soul, /## 对话后的长期指令/);
    assert.match(rendered.soul, /长期记住用户不喜欢刷屏。/);
    assert.match(rendered.soul, /作者：tester/);
    assert.match(rendered.soul, /版本：2\.0\.1/);
    assert.match(rendered.soul, /标签：wechat、watchtower/);
    assert.match(rendered.soul, /名称：记忆书/);
    assert.match(rendered.soul, /### 条目 2（停用）/);
    assert.match(rendered.soul, /触发词：key-1/);
    assert.match(rendered.soul, /其余 2 个角色书条目未展开。/);
  } finally {
    await close(server);
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
  }
});

test('persona drafts keep revision history and can roll back without writing OpenClaw files', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  const workspaceDir = await mkdtemp(join(tmpdir(), 'watchtower-openclaw-'));
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  await writeFile(join(workspaceDir, 'SOUL.md'), '# Existing Agent SOUL\n');
  const server = createWatchtowerHttpServer({ dataDir, staticDir, openClawWorkspaceDir: workspaceDir });

  try {
    const baseUrl = await listen(server);
    const created = await postJson(`${baseUrl}/api/personas`, {
      name: '历史测试',
      soul: '# V1 SOUL',
    });
    const updated = await postJson(`${baseUrl}/api/personas`, {
      id: created.persona.id,
      name: '历史测试',
      soul: '# V2 SOUL',
    });
    assert.equal(updated.persona.soul, '# V2 SOUL');

    const history = await getJson(`${baseUrl}/api/personas/${encodeURIComponent(created.persona.id)}/history`);
    assert.equal(history.history.length, 1);
    assert.equal(history.history[0].soul, '# V1 SOUL');
    const denied = await fetch(`${baseUrl}/api/personas/${encodeURIComponent(created.persona.id)}/rollback`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ revisionId: history.history[0].revisionId, confirmRollback: false }),
    });
    assert.equal(denied.status, 400);

    const rolledBack = await postJson(`${baseUrl}/api/personas/${encodeURIComponent(created.persona.id)}/rollback`, {
      revisionId: history.history[0].revisionId,
      confirmRollback: true,
    });
    assert.equal(rolledBack.persona.soul, '# V1 SOUL');
    assert.equal(await readFile(join(workspaceDir, 'SOUL.md'), 'utf8'), '# Existing Agent SOUL\n');

    const after = await getJson(`${baseUrl}/api/personas/${encodeURIComponent(created.persona.id)}/history`);
    assert.equal(after.history[0].soul, '# V2 SOUL');
    const auditText = await readFile(join(dataDir, 'audit.log.jsonl'), 'utf8');
    assert.match(auditText, /persona.rollback/);
  } finally {
    await close(server);
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
    await rm(workspaceDir, { recursive: true, force: true });
  }
});

test('OpenClaw SOUL sync is disabled by default and requires explicit confirmation', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  const openClawWorkspaceDir = await mkdtemp(join(tmpdir(), 'watchtower-openclaw-workspace-'));
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  await writeFile(join(openClawWorkspaceDir, 'SOUL.md'), '# Old SOUL\n');

  const disabledServer = createWatchtowerHttpServer({ dataDir, staticDir, openClawWorkspaceDir });
  try {
    const baseUrl = await listen(disabledServer);
    await postJson(`${baseUrl}/api/personas`, {
      id: 'wechat-sync',
      name: '同步测试',
      soul: '# New SOUL\n\n新的人设。',
      agents: '# New AGENTS\n\n使用 Watchtower MCP。',
      user: '# New USER\n\n用户偏好短回复。',
    });
    const denied = await fetch(`${baseUrl}/api/personas/wechat-sync/sync-openclaw-soul`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirmSync: true }),
    });
    assert.equal(denied.status, 403);
    assert.equal(await readFile(join(openClawWorkspaceDir, 'SOUL.md'), 'utf8'), '# Old SOUL\n');
  } finally {
    await close(disabledServer);
  }

  const enabledServer = createWatchtowerHttpServer({ dataDir, staticDir, openClawWorkspaceDir, allowOpenClawPersonaSync: true });
  try {
    const baseUrl = await listen(enabledServer);
    const needsConfirm = await fetch(`${baseUrl}/api/personas/wechat-sync/sync-openclaw-soul`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirmSync: false }),
    });
    assert.equal(needsConfirm.status, 400);

    const synced = await postJson(`${baseUrl}/api/personas/wechat-sync/sync-openclaw-soul`, { confirmSync: true });
    assert.equal(synced.synced, true);
    assert.match(synced.backupPath, /SOUL\.md\.backup-/);
    assert.equal(await readFile(join(openClawWorkspaceDir, 'SOUL.md'), 'utf8'), '# New SOUL\n\n新的人设。\n');

    const syncedFiles = await postJson(`${baseUrl}/api/personas/wechat-sync/sync-openclaw-files`, { confirmSync: true });
    assert.equal(syncedFiles.synced, true);
    assert.deepEqual(syncedFiles.files.map((file: { fileName: string }) => file.fileName), ['SOUL.md', 'AGENTS.md', 'USER.md']);
    assert.equal(await readFile(join(openClawWorkspaceDir, 'AGENTS.md'), 'utf8'), '# New AGENTS\n\n使用 Watchtower MCP。\n');
    assert.equal(await readFile(join(openClawWorkspaceDir, 'USER.md'), 'utf8'), '# New USER\n\n用户偏好短回复。\n');
  } finally {
    await close(enabledServer);
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
    await rm(openClawWorkspaceDir, { recursive: true, force: true });
  }
});

test('manages personas across selectable OpenClaw agents', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-http-data-'));
  const staticDir = await mkdtemp(join(tmpdir(), 'watchtower-http-static-'));
  const openClawRoot = await mkdtemp(join(tmpdir(), 'watchtower-openclaw-root-'));
  const workspacesRoot = join(openClawRoot, 'workspaces');
  const mainDir = join(workspacesRoot, 'main');
  const liteDir = join(workspacesRoot, 'wechat-lite');
  await mkdir(mainDir, { recursive: true });
  await mkdir(liteDir, { recursive: true });
  await writeFile(join(staticDir, 'index.html'), '<h1>Watchtower</h1>');
  await writeFile(join(mainDir, 'SOUL.md'), '# Main SOUL\n');
  await writeFile(join(mainDir, 'AGENTS.md'), '# Main AGENTS\n');
  await writeFile(join(mainDir, 'USER.md'), '# Main USER\n');
  await writeFile(join(liteDir, 'SOUL.md'), '# Lite SOUL\n');
  await writeFile(join(liteDir, 'AGENTS.md'), '# Lite AGENTS\n');
  await writeFile(join(liteDir, 'USER.md'), '# Lite USER\n');

  const server = createWatchtowerHttpServer({
    dataDir,
    staticDir,
    openClawWorkspaceDir: liteDir,
    allowOpenClawPersonaSync: true,
  });

  try {
    const baseUrl = await listen(server);
    const agents = await getJson(`${baseUrl}/api/openclaw/agents`);
    assert.deepEqual(agents.agents.map((agent: { id: string }) => agent.id), ['main', 'wechat-lite']);
    assert.equal(agents.defaultAgentId, 'wechat-lite');

    const mainFiles = await getJson(`${baseUrl}/api/openclaw/agents/main/persona-files`);
    assert.equal(mainFiles.files['SOUL.md'], '# Main SOUL\n');
    assert.equal(mainFiles.files['AGENTS.md'], '# Main AGENTS\n');
    assert.equal(mainFiles.files['USER.md'], '# Main USER\n');

    const partial = await postJson(`${baseUrl}/api/personas`, {
      name: '只应用灵魂',
      description: '应用角色卡时只覆盖 SOUL，保留 Agent 工具和用户规则',
      soul: '# Applied SOUL',
      agents: '# Persona AGENTS should stay in the record only',
      user: '# Persona USER should stay in the record only',
    });
    assert.equal(partial.persona.agents, '# Persona AGENTS should stay in the record only');
    const soulOnlyUpdate = await postJson(`${baseUrl}/api/personas`, {
      id: partial.persona.id,
      name: '只应用灵魂',
      description: '角色卡库只保留 SOUL',
      soul: '# Applied SOUL',
      agents: '',
      user: '',
    });
    assert.equal(soulOnlyUpdate.persona.agents, undefined);
    assert.equal(soulOnlyUpdate.persona.user, undefined);
    const needsConfirm = await fetch(`${baseUrl}/api/personas/${partial.persona.id}/apply-to-agent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: 'main', confirmSync: false }),
    });
    assert.equal(needsConfirm.status, 400);

    const applyPreview = await postJson(`${baseUrl}/api/personas/${partial.persona.id}/preview-apply-to-agent`, {
      agentId: 'main',
      files: ['SOUL.md'],
    });
    assert.equal(applyPreview.agent.id, 'main');
    assert.deepEqual(applyPreview.files.map((file: { fileName: string }) => file.fileName), ['SOUL.md']);
    assert.equal(applyPreview.files[0].action, 'update');
    assert.equal(applyPreview.files[0].changed, true);
    assert.match(applyPreview.files[0].previewLines.join('\n'), /Applied SOUL/);
    assert.equal(await readFile(join(mainDir, 'SOUL.md'), 'utf8'), '# Main SOUL\n');

    const applied = await postJson(`${baseUrl}/api/personas/${partial.persona.id}/apply-to-agent`, {
      agentId: 'main',
      confirmSync: true,
      files: ['SOUL.md'],
    });
    assert.deepEqual(applied.files.map((file: { fileName: string }) => file.fileName), ['SOUL.md']);
    assert.equal(await readFile(join(mainDir, 'SOUL.md'), 'utf8'), '# Applied SOUL\n');
    assert.equal(await readFile(join(mainDir, 'AGENTS.md'), 'utf8'), '# Main AGENTS\n');
    assert.equal(await readFile(join(mainDir, 'USER.md'), 'utf8'), '# Main USER\n');

    const live = await postJson(`${baseUrl}/api/openclaw/agents/main/persona-files`, {
      name: '实时编辑快照',
      description: '从 main 直接写回',
      soul: '# Live SOUL',
      agents: '',
      user: '# Live USER',
      confirmSync: true,
    });
    assert.equal(live.synced, true);
    assert.deepEqual(live.files.map((file: { fileName: string }) => file.fileName), ['SOUL.md', 'AGENTS.md', 'USER.md']);
    assert.equal(await readFile(join(mainDir, 'SOUL.md'), 'utf8'), '# Live SOUL\n');
    assert.equal(await readFile(join(mainDir, 'AGENTS.md'), 'utf8'), '\n');
    assert.equal(await readFile(join(mainDir, 'USER.md'), 'utf8'), '# Live USER\n');

    const afterLive = await getJson(`${baseUrl}/api/personas`);
    assert.equal(afterLive.personas.length, 2);
    assert.equal(afterLive.personas.some((persona: { name: string }) => persona.name === '实时编辑快照'), true);

    const directPreview = await postJson(`${baseUrl}/api/openclaw/agents/main/persona-files-preview`, {
      soul: '# Direct SOUL',
      agents: '# Direct AGENTS',
      user: '# Direct USER',
    });
    assert.deepEqual(directPreview.files.map((file: { fileName: string }) => file.fileName), ['SOUL.md', 'AGENTS.md', 'USER.md']);
    assert.equal(directPreview.files.filter((file: { changed: boolean }) => file.changed).length, 3);
    assert.match(directPreview.files.find((file: { fileName: string }) => file.fileName === 'AGENTS.md').previewLines.join('\n'), /Direct AGENTS/);
    assert.equal(await readFile(join(mainDir, 'AGENTS.md'), 'utf8'), '\n');

    const directSave = await postJson(`${baseUrl}/api/openclaw/agents/main/persona-files`, {
      soul: '# Direct SOUL',
      agents: '# Direct AGENTS',
      user: '# Direct USER',
      confirmSync: true,
      saveSnapshot: false,
    });
    assert.equal(directSave.synced, true);
    assert.equal(directSave.persona, undefined);
    assert.equal(await readFile(join(mainDir, 'SOUL.md'), 'utf8'), '# Direct SOUL\n');
    assert.equal(await readFile(join(mainDir, 'AGENTS.md'), 'utf8'), '# Direct AGENTS\n');
    assert.equal(await readFile(join(mainDir, 'USER.md'), 'utf8'), '# Direct USER\n');
    const afterDirectSave = await getJson(`${baseUrl}/api/personas`);
    assert.equal(afterDirectSave.personas.length, 2);

    const deleted = await postJson(`${baseUrl}/api/personas/${partial.persona.id}/delete`, { confirmDelete: true });
    assert.equal(deleted.deleted, true);
    const afterDelete = await getJson(`${baseUrl}/api/personas`);
    assert.equal(afterDelete.personas.length, 1);
  } finally {
    await close(server);
    await rm(dataDir, { recursive: true, force: true });
    await rm(staticDir, { recursive: true, force: true });
    await rm(openClawRoot, { recursive: true, force: true });
  }
});

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function getJson(url: string, headers?: Record<string, string>): Promise<any> {
  const response = await fetch(url, { headers });
  if (!response.ok) assert.fail(await response.text());
  return response.json();
}

async function getText(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) assert.fail(await response.text());
  return response.text();
}

async function rawGet(url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  const parsed = new URL(url);
  return await new Promise((resolve, reject) => {
    const req = request({
      hostname: parsed.hostname,
      port: parsed.port,
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers,
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function postJson(url: string, body: unknown, headers?: Record<string, string>): Promise<any> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  if (!response.ok) assert.fail(await response.text());
  return response.json();
}

class FakeSourceAdapter implements SourceAdapter {
  constructor(private readonly events: NormalizedEvent[]) {}

  async fetch(_task: MonitorTask): Promise<NormalizedEvent[]> {
    return this.events;
  }
}

function event(id: string, title: string): NormalizedEvent {
  return {
    eventId: `v2ex:${id}`,
    source: 'v2ex',
    sourceItemId: id,
    title,
    capturedAt: '2026-08-25T00:00:00.000Z',
  };
}
