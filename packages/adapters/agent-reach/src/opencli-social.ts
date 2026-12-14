import type { MonitorTask, NormalizedEvent, SourceAdapter } from '@watchtower-mcp/core';
import { defaultRunner, openCliCommand, type CommandRunner } from './command-utils.js';
import { isObject, normalizeDate, numberField, stableHash, stringField, type JsonObject } from './shared.js';

export type OpenCliSocialPlatform = 'twitter' | 'reddit' | 'facebook' | 'instagram' | 'xueqiu' | 'douyin';

interface ParsedOpenCliTarget {
  command: string;
  args: string[];
}

const READ_COMMANDS: Record<OpenCliSocialPlatform, Record<string, { command: string; requiresValue: boolean }>> = {
  twitter: {
    search: { command: 'search', requiresValue: true },
    tweets: { command: 'tweets', requiresValue: true },
    profile: { command: 'profile', requiresValue: true },
    trending: { command: 'trending', requiresValue: false },
    timeline: { command: 'timeline', requiresValue: false },
    article: { command: 'article', requiresValue: true },
    thread: { command: 'thread', requiresValue: true },
  },
  reddit: {
    search: { command: 'search', requiresValue: true },
    subreddit: { command: 'subreddit', requiresValue: true },
    hot: { command: 'hot', requiresValue: false },
    popular: { command: 'popular', requiresValue: false },
    frontpage: { command: 'frontpage', requiresValue: false },
    read: { command: 'read', requiresValue: true },
    'user-posts': { command: 'user-posts', requiresValue: true },
    'user-comments': { command: 'user-comments', requiresValue: true },
  },
  facebook: {
    search: { command: 'search', requiresValue: true },
    profile: { command: 'profile', requiresValue: true },
    feed: { command: 'feed', requiresValue: false },
    groups: { command: 'groups', requiresValue: false },
    events: { command: 'events', requiresValue: false },
    notifications: { command: 'notifications', requiresValue: false },
  },
  instagram: {
    search: { command: 'search', requiresValue: true },
    user: { command: 'user', requiresValue: true },
    profile: { command: 'profile', requiresValue: true },
    explore: { command: 'explore', requiresValue: false },
  },
  xueqiu: {
    search: { command: 'search', requiresValue: true },
    stock: { command: 'stock', requiresValue: true },
    hot: { command: 'hot', requiresValue: false },
    'hot-stock': { command: 'hot-stock', requiresValue: false },
    comments: { command: 'comments', requiresValue: true },
    kline: { command: 'kline', requiresValue: true },
    'earnings-date': { command: 'earnings-date', requiresValue: true },
  },
  douyin: {
    search: { command: 'search', requiresValue: true },
    'user-videos': { command: 'user-videos', requiresValue: true },
    videos: { command: 'videos', requiresValue: false },
    profile: { command: 'profile', requiresValue: false },
    hashtag: { command: 'hashtag', requiresValue: true },
    activities: { command: 'activities', requiresValue: false },
    collections: { command: 'collections', requiresValue: false },
    stats: { command: 'stats', requiresValue: true },
  },
};

export class OpenCliSocialAdapter implements SourceAdapter {
  constructor(
    private readonly platform: OpenCliSocialPlatform,
    private readonly options: {
      opencliBin?: string;
      timeoutMs?: number;
      runner?: CommandRunner;
    } = {},
  ) {}

  async fetch(task: MonitorTask): Promise<NormalizedEvent[]> {
    const parsed = parseOpenCliSocialTarget(this.platform, task.source.target);
    const command = openCliCommand(this.options.opencliBin, [
      this.platform,
      parsed.command,
      ...parsed.args,
      '-f',
      'json',
    ]);
    let result;
    try {
      result = await (this.options.runner ?? defaultRunner)(command.file, command.args, {
        timeout: this.options.timeoutMs ?? 120_000,
        maxBuffer: 10 * 1024 * 1024,
      });
    } catch (error) {
      if (isAuthenticationError(error)) throw new Error(authRequiredMessage(this.platform, error));
      throw error;
    }
    if (isAuthenticationOutput(result.stdout)) throw new Error(authRequiredMessage(this.platform, result.stdout));
    try {
      return normalizeOpenCliSocialRows(JSON.parse(result.stdout), this.platform, parsed.command);
    } catch (error) {
      throw new Error(`OpenCLI ${this.platform} ${parsed.command} returned non-JSON output: ${String(error).slice(0, 200)}`);
    }
  }
}

export function parseOpenCliSocialTarget(platform: OpenCliSocialPlatform, target: string): ParsedOpenCliTarget {
  const trimmed = target.trim();
  if (!trimmed) throw new Error(`${platform} target is required`);
  const table = READ_COMMANDS[platform];
  const [rawKind, rawValue] = trimmed.includes(':') ? trimmed.split(/:(.+)/, 2) : [defaultKind(platform, trimmed), trimmed];
  const kind = rawKind.trim().toLocaleLowerCase();
  const spec = table[kind];
  if (!spec) throw new Error(`${platform} target kind must be one of: ${Object.keys(table).join(', ')}`);
  const value = rawValue.trim();
  if (spec.requiresValue && !value) throw new Error(`${platform} ${kind} target value is required`);
  return { command: spec.command, args: spec.requiresValue ? [value] : [] };
}

export function openCliSocialReadKinds(platform: OpenCliSocialPlatform): string[] {
  return Object.keys(READ_COMMANDS[platform]);
}

export function normalizeOpenCliSocialRows(raw: unknown, platform: OpenCliSocialPlatform, command: string): NormalizedEvent[] {
  return extractRows(raw).map((row) => normalizeOpenCliSocialRow(row, platform, command));
}

function defaultKind(platform: OpenCliSocialPlatform, target: string): string {
  if (['hot', 'popular', 'frontpage', 'feed', 'groups', 'events', 'notifications', 'explore', 'trending', 'timeline', 'hot-stock', 'activities', 'collections', 'videos', 'profile'].includes(target)) {
    return target;
  }
  if (platform === 'xueqiu' && /^[A-Z]{1,6}$/.test(target)) return 'stock';
  if (platform === 'twitter') return 'tweets';
  if (platform === 'instagram') return 'user';
  if (platform === 'douyin') return 'search';
  if (platform === 'reddit') return 'subreddit';
  return 'search';
}

function extractRows(raw: unknown): JsonObject[] {
  if (Array.isArray(raw)) return raw.filter(isObject);
  if (!isObject(raw)) return [];
  for (const key of ['items', 'data', 'results', 'posts', 'tweets', 'users', 'rows']) {
    const value = raw[key];
    if (Array.isArray(value)) return value.filter(isObject);
  }
  return [raw];
}

function isAuthenticationError(error: unknown): boolean {
  return isAuthenticationOutput(commandErrorDetails(error));
}

function isAuthenticationOutput(output: unknown): boolean {
  const details = String(output ?? '').toLowerCase();
  return details.includes('auth_required')
    || details.includes('login_required')
    || details.includes('requires login')
    || details.includes('login required')
    || details.includes('login wall')
    || details.includes('need login')
    || details.includes('not logged in')
    || details.includes('please login')
    || details.includes('please log in')
    || details.includes('unauthorized')
    || details.includes('/login')
    || details.includes('请登录')
    || details.includes('登录后');
}

function authRequiredMessage(platform: OpenCliSocialPlatform, error: unknown): string {
  const details = commandErrorDetails(error).replace(/\s+/g, ' ').trim();
  return [
    `AUTH_REQUIRED: ${platform} 登录状态失效或被登录页拦截。`,
    `请先在 OpenCLI Browser 中重新打开 ${platform} 并确认账号已登录/授权，然后回到 Watchtower 手动运行一次该任务。`,
    'Watchtower 不会自动保存 Cookie、私信、验证码或账号凭据。',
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

function normalizeOpenCliSocialRow(row: JsonObject, platform: OpenCliSocialPlatform, command: string): NormalizedEvent {
  const id = socialId(row);
  const capturedAt = new Date().toISOString();
  return {
    eventId: `${platform}:${command}:${id}`,
    source: platform,
    sourceItemId: id,
    author: socialAuthor(row),
    title: socialTitle(row),
    body: socialBody(row),
    url: safeHttpUrl(stringField(row, 'url') ?? stringField(row, 'link') ?? stringField(row, 'html_url')),
    publishedAt: normalizeDate(stringField(row, 'created_at') ?? stringField(row, 'time') ?? stringField(row, 'date') ?? numberField(row, 'timestamp')),
    capturedAt,
    metadata: {
      sourceAdapter: 'agent-reach',
      command,
      score: numberField(row, 'score'),
      replies: numberField(row, 'replies') ?? numberField(row, 'comments'),
      likes: numberField(row, 'likes'),
      symbol: stringField(row, 'symbol'),
      price: numberField(row, 'price') ?? numberField(row, 'current'),
    },
  };
}

function socialId(row: JsonObject): string {
  return String(
    stringField(row, 'id')
    ?? stringField(row, 'tweet_id')
    ?? stringField(row, 'post_id')
    ?? stringField(row, 'url')
    ?? stringField(row, 'symbol')
    ?? numberField(row, 'id')
    ?? `fallback-${stableHash(JSON.stringify({
      title: socialTitle(row),
      body: socialBody(row),
      author: socialAuthor(row),
      url: stringField(row, 'url') ?? stringField(row, 'link') ?? stringField(row, 'html_url'),
    }))}`,
  );
}

function socialTitle(row: JsonObject): string | undefined {
  return stringField(row, 'title') ?? stringField(row, 'name') ?? stringField(row, 'display_name') ?? stringField(row, 'symbol');
}

function socialBody(row: JsonObject): string | undefined {
  return stringField(row, 'text') ?? stringField(row, 'body') ?? stringField(row, 'content') ?? stringField(row, 'description');
}

function socialAuthor(row: JsonObject): string | undefined {
  const user = isObject(row.user) ? row.user : isObject(row.author) ? row.author : undefined;
  return stringField(row, 'author') ?? stringField(row, 'username') ?? stringField(row, 'user') ?? (user ? stringField(user, 'username') ?? stringField(user, 'name') ?? stringField(user, 'screen_name') : undefined);
}

function safeHttpUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}
