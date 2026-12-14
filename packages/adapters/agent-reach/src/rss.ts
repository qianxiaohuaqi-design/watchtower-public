import { isIP } from 'node:net';
import type { MonitorTask, NormalizedEvent, SourceAdapter } from '@watchtower-mcp/core';
import { defaultRunner, type CommandRunner } from './command-utils.js';
import { normalizeDate, stableHash } from './shared.js';

const MAX_FETCH_TEXT_BYTES = 5 * 1024 * 1024;

export interface TextFetcher {
  fetchText(url: string): Promise<string>;
}

type FetchFunction = (
  url: string,
  init: {
    headers: Record<string, string>;
    signal: AbortSignal;
  },
) => Promise<{
  ok: boolean;
  status: number;
  statusText: string;
  body?: {
    getReader?: () => {
      read(): Promise<{ done: boolean; value?: Uint8Array }>;
      releaseLock?: () => void;
    };
  } | null;
  text(): Promise<string>;
}>;

export class RssAdapter implements SourceAdapter {
  constructor(private readonly fetcher: TextFetcher = new FetchTextClient()) {}

  async fetch(task: MonitorTask): Promise<NormalizedEvent[]> {
    const xml = await this.fetcher.fetchText(task.source.target);
    return normalizeRssFeed(xml);
  }
}

export class FetchTextClient implements TextFetcher {
  constructor(
    private readonly options: {
      curlBin?: string;
      timeoutSeconds?: number;
      runner?: CommandRunner;
      fetchFn?: FetchFunction;
    } = {},
  ) {}

  async fetchText(url: string): Promise<string> {
    const safeUrl = requireHttpUrl(url);
    try {
      return await this.fetchWithCurl(safeUrl);
    } catch (curlError) {
      try {
        return await this.fetchWithNode(safeUrl);
      } catch (fetchError) {
        throw new Error(
          `FetchTextClient failed with curl and fetch; curl=${summarizeError(curlError)}; fetch=${summarizeError(fetchError)}`,
        );
      }
    }
  }

  private async fetchWithCurl(url: string): Promise<string> {
    const result = await (this.options.runner ?? defaultRunner)(this.options.curlBin ?? defaultCurlBin(), [
      '-L',
      '-sS',
      '--max-time',
      String(this.options.timeoutSeconds ?? 30),
      '-A',
      'watchtower-mcp/0.1',
      url,
    ], {
      timeout: (this.options.timeoutSeconds ?? 30) * 1000 + 5_000,
      maxBuffer: 5 * 1024 * 1024,
    });
    return result.stdout;
  }

  private async fetchWithNode(url: string): Promise<string> {
    const fetchFn = this.options.fetchFn ?? globalThis.fetch;
    if (!fetchFn) throw new Error('global fetch is not available');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), (this.options.timeoutSeconds ?? 30) * 1000);
    try {
      const response = await fetchFn(url, {
        headers: {
          'User-Agent': 'watchtower-mcp/0.1',
        },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
      }
      return await readLimitedText(response);
    } finally {
      clearTimeout(timer);
    }
  }
}

export function normalizeRssFeed(xml: string): NormalizedEvent[] {
  const entries = blocks(xml, 'item').length > 0 ? blocks(xml, 'item') : blocks(xml, 'entry');
  return entries.map((entry) => {
    const title = tagText(entry, 'title');
    const link = tagText(entry, 'link') ?? atomLink(entry);
    const published = tagText(entry, 'pubDate') ?? tagText(entry, 'published') ?? tagText(entry, 'updated');
    const id = tagText(entry, 'guid') ?? tagText(entry, 'id') ?? link ?? `fallback-${stableHash(entry)}`;
    const capturedAt = new Date().toISOString();
    return {
      eventId: `rss:${stableHash(id)}`,
      source: 'rss',
      sourceItemId: id,
      title,
      body: tagText(entry, 'description') ?? tagText(entry, 'summary') ?? tagText(entry, 'content'),
      url: safeHttpUrl(link),
      publishedAt: normalizeDate(published),
      capturedAt,
      metadata: {
        sourceAdapter: 'agent-reach',
      },
    };
  });
}

function blocks(xml: string, tag: string): string[] {
  return [...xml.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'gi'))].map((match) => match[1] ?? '');
}

function tagText(xml: string, tag: string): string | undefined {
  const match = xml.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return match?.[1] ? decodeXml(stripCdata(match[1]).replace(/<[^>]+>/g, '').trim()) : undefined;
}

function atomLink(xml: string): string | undefined {
  const match = xml.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*>/i);
  return match?.[1] ? decodeXml(match[1]) : undefined;
}

function stripCdata(value: string): string {
  return value.replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '');
}

function decodeXml(value: string): string {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'");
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

function defaultCurlBin(): string {
  return process.platform === 'win32' ? 'curl.exe' : 'curl';
}

export function requireHttpUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && isPublicFetchHost(parsed.hostname)) return parsed.toString();
  } catch {
    // Fall through to the uniform error below.
  }
  throw new Error('FetchTextClient only accepts public http/https URLs');
}

function summarizeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, ' ').trim().slice(0, 240);
}

function isPublicFetchHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost')) return false;
  const ipType = isIP(host);
  if (ipType === 4) return isPublicIpv4(host);
  if (ipType === 6) return isPublicIpv6(host);
  return true;
}

function isPublicIpv4(host: string): boolean {
  const parts = host.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [first, second] = parts;
  if (first === undefined || second === undefined) return false;
  if (first === 0 || first === 10 || first === 127) return false;
  if (first === 100 && second >= 64 && second <= 127) return false;
  if (first === 169 && second === 254) return false;
  if (first === 172 && second >= 16 && second <= 31) return false;
  if (first === 192 && second === 168) return false;
  if (first >= 224) return false;
  return true;
}

function isPublicIpv6(host: string): boolean {
  const normalized = host.toLowerCase();
  if (normalized === '::' || normalized === '::1') return false;
  if (normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('fe80:')) return false;
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice('::ffff:'.length);
    return isIP(mapped) === 4 ? isPublicIpv4(mapped) : false;
  }
  return true;
}

async function readLimitedText(response: Awaited<ReturnType<FetchFunction>>): Promise<string> {
  const reader = response.body?.getReader?.();
  if (!reader) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_FETCH_TEXT_BYTES) throw new Error('HTTP response body is too large');
    return text;
  }

  const decoder = new TextDecoder();
  let received = 0;
  let text = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const value = chunk.value ?? new Uint8Array();
      received += value.byteLength;
      if (received > MAX_FETCH_TEXT_BYTES) throw new Error('HTTP response body is too large');
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock?.();
  }
}
