import type { MonitorTask, NormalizedEvent, SourceAdapter } from '@watchtower-mcp/core';
import { FetchTextClient, type TextFetcher } from './rss.js';
import { isObject, normalizeDate, numberField, stableHash, stringField, type JsonObject } from './shared.js';

export interface JsonFetcher {
  fetchJson(url: string): Promise<unknown>;
}

export class V2exAdapter implements SourceAdapter {
  constructor(private readonly fetcher: JsonFetcher = new FetchJsonClient()) {}

  async fetch(task: MonitorTask): Promise<NormalizedEvent[]> {
    const url = v2exUrl(task.source.target);
    const raw = await this.fetcher.fetchJson(url);
    return normalizeV2exTopics(raw);
  }
}

export class FetchJsonClient implements JsonFetcher {
  constructor(private readonly fetcher: TextFetcher = new FetchTextClient()) {}

  async fetchJson(url: string): Promise<unknown> {
    return JSON.parse(await this.fetcher.fetchText(url));
  }
}

export function normalizeV2exTopics(raw: unknown): NormalizedEvent[] {
  const rows = Array.isArray(raw) ? raw.filter(isObject) : isObject(raw) ? [raw] : [];
  return rows.map((topic) => normalizeTopic(topic));
}

function normalizeTopic(topic: JsonObject): NormalizedEvent {
  const id = String(numberField(topic, 'id') ?? stringField(topic, 'id') ?? stringField(topic, 'url') ?? `fallback-${stableHash(JSON.stringify({
    title: stringField(topic, 'title'),
    body: stringField(topic, 'content') ?? stringField(topic, 'content_rendered'),
  }))}`);
  const member = isObject(topic.member) ? topic.member : undefined;
  const node = isObject(topic.node) ? topic.node : undefined;
  const capturedAt = new Date().toISOString();
  return {
    eventId: `v2ex:${id}`,
    source: 'v2ex',
    sourceItemId: id,
    author: member ? stringField(member, 'username') : undefined,
    title: stringField(topic, 'title'),
    body: stringField(topic, 'content') ?? stringField(topic, 'content_rendered'),
    url: safeHttpUrl(stringField(topic, 'url')),
    publishedAt: normalizeDate(numberField(topic, 'created')),
    capturedAt,
    metadata: {
      sourceAdapter: 'agent-reach',
      replies: numberField(topic, 'replies'),
      node: node ? stringField(node, 'name') : undefined,
    },
  };
}

function v2exUrl(target: string): string {
  const trimmed = target.trim();
  if (!trimmed || trimmed === 'hot') return 'https://www.v2ex.com/api/topics/hot.json';
  if (trimmed.startsWith('node:')) {
    const node = encodeURIComponent(trimmed.slice('node:'.length));
    return `https://www.v2ex.com/api/topics/show.json?node_name=${node}&page=1`;
  }
  return trimmed;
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
