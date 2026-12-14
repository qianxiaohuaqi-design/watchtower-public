import { createHash } from 'node:crypto';
import type { MonitorTask, NormalizedEvent, SourceAdapter } from '@watchtower-mcp/core';
import { FetchTextClient, requireHttpUrl, type TextFetcher } from './rss.js';

export class WebPageAdapter implements SourceAdapter {
  constructor(private readonly fetcher: TextFetcher = new FetchTextClient()) {}

  async fetch(task: MonitorTask): Promise<NormalizedEvent[]> {
    const url = task.source.target;
    const text = await this.fetcher.fetchText(url);
    return [normalizeWebPage(url, text)];
  }
}

export class JinaReaderClient implements TextFetcher {
  private readonly fallback = new FetchTextClient();

  async fetchText(url: string): Promise<string> {
    const safeUrl = requireHttpUrl(url);
    const readerUrl = `https://r.jina.ai/${safeUrl}`;
    try {
      return await this.fallback.fetchText(readerUrl);
    } catch {
      return await this.fallback.fetchText(safeUrl);
    }
  }
}

export function normalizeWebPage(url: string, text: string): NormalizedEvent {
  const hash = createHash('sha256').update(normalizeContent(text)).digest('hex').slice(0, 16);
  const capturedAt = new Date().toISOString();
  return {
    eventId: `web:${hash}`,
    source: 'web',
    sourceItemId: safeHttpUrl(url) ?? `url:${hash}`,
    title: titleFromText(text) ?? safeHttpUrl(url),
    body: text.slice(0, 2000),
    url: safeHttpUrl(url),
    capturedAt,
    metadata: {
      sourceAdapter: 'agent-reach',
      contentHash: hash,
      length: text.length,
    },
  };
}

function normalizeContent(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function titleFromText(text: string): string | undefined {
  const firstLine = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  return firstLine?.slice(0, 160);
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
