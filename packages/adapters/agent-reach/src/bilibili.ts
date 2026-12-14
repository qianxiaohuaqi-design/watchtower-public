import type { MonitorTask, NormalizedEvent, SourceAdapter } from '@watchtower-mcp/core';
import { defaultRunner, openCliCommand, type CommandRunner } from './command-utils.js';
import { isObject, numberField, stableHash, stringField, type JsonObject } from './shared.js';

export interface BilibiliClient {
  search(task: MonitorTask): Promise<unknown>;
}

export class BilibiliAdapter implements SourceAdapter {
  constructor(private readonly client: BilibiliClient) {}

  async fetch(task: MonitorTask): Promise<NormalizedEvent[]> {
    return normalizeBilibiliSearchResult(await this.client.search(task));
  }
}

export class OpenCliBilibiliSearchClient implements BilibiliClient {
  constructor(
    private readonly options: {
      opencliBin?: string;
      timeoutMs?: number;
      runner?: CommandRunner;
    } = {},
  ) {}

  async search(task: MonitorTask): Promise<unknown> {
    const command = openCliCommand(this.options.opencliBin, bilibiliReadCommandArgs(task.source.target));
    const result = await (this.options.runner ?? defaultRunner)(command.file, command.args, {
      timeout: this.options.timeoutMs ?? 120_000,
      maxBuffer: 5 * 1024 * 1024,
    });
    try {
      return JSON.parse(result.stdout);
    } catch (error) {
      throw new Error(`OpenCLI bilibili search returned non-JSON output: ${String(error).slice(0, 200)}`);
    }
  }
}

export function bilibiliReadCommandArgs(target: string): string[] {
  const parsed = parseBilibiliTarget(target);
  switch (parsed.kind) {
    case 'search':
      return ['bilibili', 'search', parsed.value, '-f', 'json'];
    case 'hot':
      return ['bilibili', 'hot', '-f', 'json'];
    case 'ranking':
      return ['bilibili', 'ranking', '-f', 'json'];
    case 'video':
      return ['bilibili', 'video', parsed.value, '-f', 'json'];
    case 'user-videos':
      return ['bilibili', 'user-videos', parsed.value, '-f', 'json'];
  }
}

export function parseBilibiliTarget(target: string): { kind: 'search' | 'hot' | 'ranking' | 'video' | 'user-videos'; value: string } {
  const trimmed = target.trim();
  if (!trimmed) throw new Error('Bilibili target is required');
  if (trimmed === 'hot') return { kind: 'hot', value: '' };
  if (trimmed === 'ranking' || trimmed === 'rank') return { kind: 'ranking', value: '' };
  if (trimmed.startsWith('search:')) {
    const value = trimmed.slice('search:'.length).trim();
    if (!value) throw new Error('Bilibili search query is required');
    return { kind: 'search', value };
  }
  if (trimmed.startsWith('video:')) return { kind: 'video', value: requireBvid(trimmed.slice('video:'.length)) };
  if (/^BV[0-9A-Za-z]+$/.test(trimmed)) return { kind: 'video', value: trimmed };
  if (trimmed.startsWith('user-videos:')) return { kind: 'user-videos', value: requireNumericId(trimmed.slice('user-videos:'.length)) };
  if (trimmed.startsWith('user:')) return { kind: 'user-videos', value: requireNumericId(trimmed.slice('user:'.length)) };
  return { kind: 'search', value: trimmed };
}

export function normalizeBilibiliSearchResult(raw: unknown): NormalizedEvent[] {
  const rows = extractRows(raw);
  return rows.map((row) => normalizeBiliRow(row));
}

function extractRows(raw: unknown): JsonObject[] {
  if (Array.isArray(raw)) return raw.filter(isObject);
  if (!isObject(raw)) return [];
  const items = raw.items ?? raw.data ?? raw.results;
  return Array.isArray(items) ? items.filter(isObject) : [raw];
}

function normalizeBiliRow(row: JsonObject): NormalizedEvent {
  const url = cleanBilibiliUrl(stringField(row, 'url'));
  const bvid = stringField(row, 'bvid') ?? bvidFromUrl(url);
  const title = stringField(row, 'title');
  const owner = isObject(row.owner) ? row.owner : undefined;
  const author = stringField(row, 'author') ?? stringField(row, 'owner') ?? stringField(row, 'up') ?? (owner ? stringField(owner, 'name') : undefined);
  const id = bvid ?? `fallback-${stableHash(JSON.stringify({ title, author, url }))}`;
  const capturedAt = new Date().toISOString();

  return {
    eventId: `bilibili:${id}`,
    source: 'bilibili',
    sourceItemId: id,
    author,
    title,
    body: title,
    url,
    capturedAt,
    metadata: {
      sourceAdapter: 'agent-reach',
      rank: numberField(row, 'rank'),
      score: numberField(row, 'score'),
      play: numberField(row, 'play') ?? numberField(row, 'view') ?? numberField(row, 'views'),
      danmaku: numberField(row, 'danmaku'),
    },
  };
}

function bvidFromUrl(url: string | undefined): string | undefined {
  return url?.match(/\/video\/(BV[0-9A-Za-z]+)/)?.[1];
}

function cleanBilibiliUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    parsed.search = '';
    parsed.hash = '';
    return parsed.hostname.endsWith('bilibili.com') ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

function requireBvid(value: string): string {
  const trimmed = value.trim();
  if (/^BV[0-9A-Za-z]+$/.test(trimmed)) return trimmed;
  throw new Error('Bilibili video target must be a BV id');
}

function requireNumericId(value: string): string {
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return trimmed;
  throw new Error('Bilibili user target must be a numeric UID');
}
