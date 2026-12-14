import type { MonitorTask, NormalizedComment, NormalizedEvent, SourceAdapter } from '@watchtower-mcp/core';
import { defaultRunner, openCliCommand, type CommandRunner } from './command-utils.js';
import { stableHash } from './shared.js';

export interface AgentReachXhsClient {
  search(task: MonitorTask): Promise<unknown>;
}

export class AgentReachXiaohongshuAdapter implements SourceAdapter {
  constructor(private readonly client: AgentReachXhsClient) {}

  async fetch(task: MonitorTask): Promise<NormalizedEvent[]> {
    const raw = await this.client.search(task);
    return normalizeAgentReachXhsResult(raw);
  }
}

export class OpenCliXiaohongshuSearchClient implements AgentReachXhsClient {
  constructor(
    private readonly options: {
      opencliBin?: string;
      limit?: number;
      detailLimit?: number;
      timeoutMs?: number;
      runner?: CommandRunner;
    } = {},
  ) {}

  async search(task: MonitorTask): Promise<unknown> {
    const runner = this.options.runner ?? defaultRunner;
    const limit = Math.max(1, Math.min(this.options.limit ?? 20, 100));
    const parsed = parseXiaohongshuTarget(task.source.target);
    const args = xiaohongshuReadCommandArgsForParsed(parsed, limit);

    let result;
    try {
      result = await this.runOpenCli(args, runner);
    } catch (error) {
      if (isRateLimitError(error)) throw new Error(rateLimitedMessage(error));
      if (isAuthenticationError(error)) throw new Error(authRequiredMessage(error));
      if (parsed.kind !== 'user' || !isRecoverableUserLookupError(error)) throw error;
      result = await this.runOpenCli(['xiaohongshu', 'search', parsed.value, '--limit', String(limit), '-f', 'json'], runner);
    }

    let parsedResult: unknown;
    try {
      parsedResult = JSON.parse(result.stdout);
    } catch (error) {
      throw new Error(`OpenCLI xiaohongshu search returned non-JSON output: ${String(error).slice(0, 200)}`);
    }

    // 搜索结果只带标题/作者等列表字段，正文（常含兑换码）和标签需要再用 note 详情补抓。
    if (parsed.kind !== 'search' && parsed.kind !== 'user') return parsedResult;
    return this.enrichWithNoteDetail(parsedResult, runner);
  }

  /**
   * 对搜索/博主结果里靠前的笔记补抓 note 详情，把正文写进 desc、标签写进 tags，
   * 这样通知模板里的 {body} / {extractedCode} / {tags} 才有数据。
   * 只补抓前 detailLimit 条，且单条失败不影响整体；detailLimit<=0 时完全跳过。
   */
  private async enrichWithNoteDetail(raw: unknown, runner: CommandRunner): Promise<unknown> {
    const detailLimit = this.resolveDetailLimit();
    if (detailLimit <= 0) return raw;
    const notes = noteObjectsFrom(raw);
    let enriched = 0;
    for (const note of notes) {
      if (enriched >= detailLimit) break;
      const url = typeof note.url === 'string' ? note.url : '';
      if (!noteIdFromUrl(url)) continue;
      try {
        const detail = await this.runOpenCli(['xiaohongshu', 'note', url, '-f', 'json'], runner);
        const fields = parseNoteDetailFields(detail.stdout);
        const content = fields.content ?? fields.desc ?? fields.body;
        if (content && !stringField(note, 'desc') && !stringField(note, 'content')) note.desc = content;
        if (fields.tags && note.tags === undefined) {
          const tags = fields.tags.split(/[,，]\s*/).map((tag) => tag.trim()).filter(Boolean);
          if (tags.length) note.tags = tags;
        }
        enriched += 1;
      } catch (error) {
        // 遇到风控/限流立刻停手：一条都没补到就上报限流，让引擎进入冷却。
        if (isRateLimitError(error)) {
          if (enriched === 0) throw new Error(rateLimitedMessage(error));
          break;
        }
        // 单条补抓失败（导航被拒/超时等）不影响其它结果
      }
    }
    return raw;
  }

  private resolveDetailLimit(): number {
    if (typeof this.options.detailLimit === 'number') return Math.max(0, Math.floor(this.options.detailLimit));
    const raw = process.env.WATCHTOWER_XHS_DETAIL_LIMIT;
    if (raw === undefined || raw.trim() === '') return 0;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
  }

  private async runOpenCli(args: string[], runner: CommandRunner) {
    const command = openCliCommand(this.options.opencliBin, withSiteSession(args));
    return runner(command.file, command.args, {
      timeout: this.options.timeoutMs ?? 120_000,
      maxBuffer: 5 * 1024 * 1024,
    });
  }
}

export function xiaohongshuReadCommandArgs(target: string, limit = 20): string[] {
  const parsed = parseXiaohongshuTarget(target);
  return xiaohongshuReadCommandArgsForParsed(parsed, limit);
}

function xiaohongshuReadCommandArgsForParsed(
  parsed: { kind: 'search' | 'topic' | 'user' | 'note' | 'comments' | 'feed'; value: string },
  limit = 20,
): string[] {
  switch (parsed.kind) {
    case 'search':
      return ['xiaohongshu', 'search', parsed.value, '--limit', String(limit), '-f', 'json'];
    case 'topic':
      return ['xiaohongshu', 'search', parsed.value, '--limit', String(limit), '-f', 'json'];
    case 'user':
      return ['xiaohongshu', 'user', parsed.value, '--limit', String(limit), '-f', 'json'];
    case 'note':
      return ['xiaohongshu', 'note', parsed.value, '-f', 'json'];
    case 'comments':
      return ['xiaohongshu', 'comments', parsed.value, '--limit', String(limit), '-f', 'json'];
    case 'feed':
      return ['xiaohongshu', 'feed', '--limit', String(limit), '-f', 'json'];
  }
}

function isRecoverableUserLookupError(error: unknown): boolean {
  const details = commandErrorDetails(error);
  return details.includes('EMPTY_RESULT')
    || details.includes('user returned no data')
    || details.includes('Malformed Xiaohongshu user snapshot')
    || details.includes('Navigation rejected');
}

/** 复用浏览器会话，节奏更像真人；WATCHTOWER_OPENCLI_SITE_SESSION=ephemeral 可改回一次性会话。 */
function withSiteSession(args: string[]): string[] {
  if (args.includes('--site-session')) return args;
  const mode = process.env.WATCHTOWER_OPENCLI_SITE_SESSION?.trim() || 'persistent';
  return mode ? [...args, '--site-session', mode] : args;
}

/** 识别小红书风控/限流信号；命中后应立刻停手并进入冷却。 */
function isRateLimitError(error: unknown): boolean {
  const details = commandErrorDetails(error).toLocaleLowerCase();
  return details.includes('请求太频繁')
    || details.includes('访问频次异常')
    || details.includes('安全限制')
    || details.includes('访问链接异常')
    || details.includes('security_block')
    || details.includes('risk control')
    || details.includes('rate limit')
    || details.includes('too many requests')
    || details.includes('429');
}

function rateLimitedMessage(error: unknown): string {
  const details = commandErrorDetails(error).replace(/\s+/g, ' ').trim();
  return `RATE_LIMITED: 小红书疑似触发风控/限流，本次已停止继续请求以免加重限制。${details ? `详情：${details.slice(0, 200)}` : ''}`;
}

function isAuthenticationError(error: unknown): boolean {
  const details = commandErrorDetails(error).toLocaleLowerCase();
  return details.includes('auth_required')
    || details.includes('requires login')
    || details.includes('login wall')
    || details.includes('/login');
}

function authRequiredMessage(error: unknown): string {
  const details = commandErrorDetails(error).replace(/\s+/g, ' ').trim();
  return [
    'AUTH_REQUIRED: 小红书登录状态失效或被登录页拦截。',
    '请先在 OpenCLI Browser 中重新打开小红书并确认账号已登录，然后回到 Watchtower 手动运行一次该任务。',
    'Watchtower 不会自动降级为搜索，也不会保存 Cookie 或 xsec_token。',
    details ? `OpenCLI 详情：${details.slice(0, 300)}` : '',
  ].filter(Boolean).join(' ');
}

function commandErrorDetails(error: unknown): string {
  if (!isObject(error)) return String(error);
  return [
    typeof error.message === 'string' ? error.message : '',
    typeof error.stdout === 'string' ? error.stdout : '',
    typeof error.stderr === 'string' ? error.stderr : '',
  ].join('\n');
}

export function parseXiaohongshuTarget(target: string): { kind: 'search' | 'topic' | 'user' | 'note' | 'comments' | 'feed'; value: string } {
  const trimmed = target.trim();
  if (!trimmed) throw new Error('Xiaohongshu target is required');
  if (trimmed === 'feed') return { kind: 'feed', value: '' };
  if (trimmed.startsWith('search:')) {
    const value = trimmed.slice('search:'.length).trim();
    if (!value) throw new Error('Xiaohongshu search query is required');
    return { kind: 'search', value };
  }
  if (trimmed.startsWith('topic:')) {
    const value = trimmed.slice('topic:'.length).trim().replace(/^#+/, '');
    if (!value) throw new Error('Xiaohongshu topic target is required');
    return { kind: 'topic', value };
  }
  if (trimmed.startsWith('user:')) {
    const value = trimmed.slice('user:'.length).trim();
    if (!value) throw new Error('Xiaohongshu user target is required');
    return { kind: 'user', value };
  }
  if (trimmed.startsWith('note:')) {
    const value = cleanNoteId(trimmed.slice('note:'.length));
    if (!value) throw new Error('Xiaohongshu note target must be a clean note id');
    return { kind: 'note', value };
  }
  if (trimmed.startsWith('comments:')) {
    const value = cleanNoteId(trimmed.slice('comments:'.length));
    if (!value) throw new Error('Xiaohongshu comments target must be a clean note id');
    return { kind: 'comments', value };
  }
  return { kind: 'search', value: trimmed };
}

export function normalizeAgentReachXhsResult(raw: unknown): NormalizedEvent[] {
  return extractNotes(raw).map((note) => normalizeNote(note));
}

type JsonObject = Record<string, unknown>;

function extractNotes(raw: unknown): JsonObject[] {
  if (Array.isArray(raw)) return raw.filter(isObject);
  if (!isObject(raw)) return [];

  const directItems = raw.items;
  if (Array.isArray(directItems)) return directItems.filter(isObject);

  const data = raw.data;
  if (isObject(data)) {
    const dataItems = data.items ?? data.notes;
    if (Array.isArray(dataItems)) return dataItems.filter(isObject);
  }

  return [raw];
}

function normalizeNote(note: JsonObject): NormalizedEvent {
  const url = stringField(note, 'url');
  const id = stringField(note, 'id') ?? stringField(note, 'note_id') ?? noteIdFromUrl(url) ?? stableFallbackId(note);
  const author = authorName(note.user);
  const body = stringField(note, 'desc') ?? stringField(note, 'content') ?? openCliRowsContent(note);
  const capturedAt = new Date().toISOString();

  return {
    eventId: `xiaohongshu:${id}`,
    source: 'xiaohongshu',
    sourceItemId: id,
    author: author ?? stringField(note, 'author'),
    title: stringField(note, 'title'),
    body,
    comments: normalizeComments(note.comments),
    imageUrls: stringArray(note.images),
    url: publicXhsUrl(url, id),
    publishedAt: normalizePublishedAt(note.time ?? note.published_at),
    capturedAt,
    metadata: {
      sourceAdapter: 'agent-reach',
      type: stringField(note, 'type'),
      likedCount: note.liked_count ?? note.likes,
      collectedCount: note.collected_count,
      commentCount: note.comment_count,
      shareCount: note.share_count,
      tags: stringArray(note.tags),
    },
  };
}

function normalizeComments(raw: unknown): NormalizedComment[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const comments = raw.filter(isObject).map((comment) => ({
    author: stringField(comment, 'user'),
    body: stringField(comment, 'content') ?? '',
  })).filter((comment) => comment.body.length > 0);
  return comments.length > 0 ? comments : undefined;
}

function normalizePublishedAt(raw: unknown): string | undefined {
  if (typeof raw === 'number') return new Date(raw > 10_000_000_000 ? raw : raw * 1000).toISOString();
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
  }
  return undefined;
}

function openCliRowsContent(note: JsonObject): string | undefined {
  const rows = note.rows;
  if (!Array.isArray(rows)) return undefined;
  const row = rows.find((item): item is JsonObject => isObject(item) && item.field === 'content');
  return row ? stringField(row, 'value') : undefined;
}

function authorName(raw: unknown): string | undefined {
  if (!isObject(raw)) return undefined;
  return stringField(raw, 'nickname') ?? stringField(raw, 'nick_name') ?? stringField(raw, 'user_id');
}

function stringField(source: JsonObject, key: string): string | undefined {
  const value = source[key];
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function stringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const values = raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  return values.length > 0 ? values : undefined;
}

function stableFallbackId(note: JsonObject): string {
  const stableText = JSON.stringify({
    title: note.title,
    desc: note.desc,
    content: note.content,
    user: note.user,
  });
  return `fallback-${stableHash(stableText)}`;
}

function noteIdFromUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const match = url.match(/\/(?:search_result|explore|note)\/([0-9a-f]{24})(?=[?#/]|$)/i);
  return match?.[1];
}

function cleanNoteId(value: string): string | undefined {
  const trimmed = value.trim();
  return /^[0-9a-f]{24}$/i.test(trimmed) ? trimmed : undefined;
}

function publicXhsUrl(url: string | undefined, noteId: string): string {
  if (!url) return `https://www.xiaohongshu.com/explore/${encodeURIComponent(noteId)}`;
  const match = url.match(/^https:\/\/(?:www\.)?xiaohongshu\.com\/(?:search_result|explore|note)\/([0-9a-f]{24})/i);
  if (!match) return `https://www.xiaohongshu.com/explore/${encodeURIComponent(noteId)}`;
  return `https://www.xiaohongshu.com/explore/${match[1]}`;
}

function noteObjectsFrom(raw: unknown): JsonObject[] {
  if (Array.isArray(raw)) return raw.filter(isObject);
  if (!isObject(raw)) return [];
  const directItems = raw.items;
  if (Array.isArray(directItems)) return directItems.filter(isObject);
  const data = raw.data;
  if (isObject(data)) {
    const dataItems = data.items ?? data.notes;
    if (Array.isArray(dataItems)) return dataItems.filter(isObject);
  }
  return [];
}

/** 把 opencli xiaohongshu note 的 [{field,value}] 输出转成普通对象。 */
function parseNoteDetailFields(stdout: string): Record<string, string> {
  const result: Record<string, string> = {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return result;
  }
  const rows = Array.isArray(parsed)
    ? parsed
    : isObject(parsed) && Array.isArray(parsed.items)
      ? parsed.items
      : [];
  for (const row of rows) {
    if (!isObject(row)) continue;
    const field = typeof row.field === 'string' ? row.field : undefined;
    const value = typeof row.value === 'string' ? row.value : undefined;
    if (field && value !== undefined) result[field] = value;
  }
  return result;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
