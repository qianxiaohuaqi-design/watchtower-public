import type { MonitorTask, NormalizedEvent, SourceAdapter } from '@watchtower-mcp/core';
import { defaultRunner, type CommandRunner } from './command-utils.js';
import { isObject, normalizeDate, numberField, stableHash, stringField, type JsonObject } from './shared.js';

export interface YoutubeClient {
  fetch(task: MonitorTask): Promise<unknown>;
}

export class YoutubeAdapter implements SourceAdapter {
  constructor(private readonly client: YoutubeClient = new YtDlpYoutubeClient()) {}

  async fetch(task: MonitorTask): Promise<NormalizedEvent[]> {
    return normalizeYoutubeItems(await this.client.fetch(task));
  }
}

export class YtDlpYoutubeClient implements YoutubeClient {
  constructor(
    private readonly options: {
      ytdlpBin?: string;
      limit?: number;
      timeoutMs?: number;
      runner?: CommandRunner;
    } = {},
  ) {}

  async fetch(task: MonitorTask): Promise<unknown> {
    const target = normalizeYoutubeTarget(task.source.target, this.options.limit ?? 10);
    const result = await (this.options.runner ?? defaultRunner)(this.options.ytdlpBin ?? 'yt-dlp', [
      '--dump-json',
      '--flat-playlist',
      '--playlist-end',
      String(this.options.limit ?? 10),
      target,
    ], {
      timeout: this.options.timeoutMs ?? 120_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    return parseYtDlpJsonLines(result.stdout);
  }
}

export function normalizeYoutubeItems(raw: unknown): NormalizedEvent[] {
  const rows = extractYoutubeRows(raw);
  return rows.map((row) => normalizeYoutubeRow(row));
}

export function normalizeYoutubeTarget(value: string, limit = 10): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error('YouTube target is required');
  if (trimmed.startsWith('search:')) {
    const query = trimmed.slice('search:'.length).trim();
    if (!query) throw new Error('YouTube search query is required');
    return `ytsearch${limit}:${query}`;
  }
  if (!isYoutubeUrl(trimmed)) throw new Error('YouTube target must be search:<query> or a youtube.com/youtu.be URL');
  return trimmed;
}

export function parseYtDlpJsonLines(stdout: string): unknown[] {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as unknown);
}

function extractYoutubeRows(raw: unknown): JsonObject[] {
  if (Array.isArray(raw)) return raw.flatMap((item) => extractYoutubeRows(item));
  if (!isObject(raw)) return [];
  if (Array.isArray(raw.entries)) return raw.entries.filter(isObject);
  return [raw];
}

function normalizeYoutubeRow(row: JsonObject): NormalizedEvent {
  const fallbackId = `fallback-${stableHash(JSON.stringify({
    title: stringField(row, 'title'),
    uploader: stringField(row, 'uploader') ?? stringField(row, 'channel') ?? stringField(row, 'channel_id'),
    webpageUrl: stringField(row, 'webpage_url') ?? stringField(row, 'url'),
  }))}`;
  const id = stringField(row, 'id') ?? stringField(row, 'display_id') ?? fallbackId;
  const url = youtubeUrl(row, id);
  const capturedAt = new Date().toISOString();

  return {
    eventId: `youtube:${id}`,
    source: 'youtube',
    sourceItemId: id,
    author: stringField(row, 'uploader') ?? stringField(row, 'channel') ?? stringField(row, 'channel_id'),
    title: stringField(row, 'title'),
    body: stringField(row, 'description'),
    url,
    publishedAt: normalizeYoutubeDate(row),
    capturedAt,
    metadata: {
      sourceAdapter: 'agent-reach',
      duration: numberField(row, 'duration'),
      viewCount: numberField(row, 'view_count'),
      channelId: stringField(row, 'channel_id'),
      liveStatus: stringField(row, 'live_status'),
    },
  };
}

function youtubeUrl(row: JsonObject, id: string): string | undefined {
  const direct = stringField(row, 'webpage_url') ?? stringField(row, 'url');
  if (direct && isYoutubeUrl(direct)) return cleanYoutubeUrl(direct);
  if (/^[A-Za-z0-9_-]{6,}$/.test(id)) return `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
  return undefined;
}

function normalizeYoutubeDate(row: JsonObject): string | undefined {
  const timestamp = numberField(row, 'timestamp') ?? numberField(row, 'release_timestamp');
  if (timestamp) return normalizeDate(timestamp);
  const uploadDate = stringField(row, 'upload_date');
  if (uploadDate?.match(/^\d{8}$/)) {
    return normalizeDate(`${uploadDate.slice(0, 4)}-${uploadDate.slice(4, 6)}-${uploadDate.slice(6, 8)}T00:00:00Z`);
  }
  return normalizeDate(stringField(row, 'release_date') ?? stringField(row, 'modified_date'));
}

function cleanYoutubeUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (!isYoutubeHost(parsed.hostname)) return undefined;
    const videoId = parsed.searchParams.get('v');
    parsed.search = videoId ? `?v=${videoId}` : '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function isYoutubeUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? isYoutubeHost(parsed.hostname) : false;
  } catch {
    return false;
  }
}

function isYoutubeHost(hostname: string): boolean {
  return hostname === 'youtu.be' || hostname === 'youtube.com' || hostname.endsWith('.youtube.com');
}
