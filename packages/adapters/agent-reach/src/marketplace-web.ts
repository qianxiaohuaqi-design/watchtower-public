import { createHash } from 'node:crypto';
import type { MonitorTask, NormalizedEvent, SourceAdapter } from '@watchtower-mcp/core';
import { FetchTextClient, type TextFetcher } from './rss.js';

export type MarketplaceWebPlatform = 'taobao' | 'tmall' | 'weidian' | 'douyin-shop';

const PLATFORM_HOSTS: Record<MarketplaceWebPlatform, string[]> = {
  taobao: ['taobao.com', 'm.taobao.com', 'item.taobao.com', 'world.taobao.com'],
  tmall: ['tmall.com', 'detail.tmall.com', 'chaoshi.tmall.com'],
  weidian: ['weidian.com', 'k.weidian.com', 'weidian.cn'],
  'douyin-shop': ['douyin.com', 'www.douyin.com', 'haohuo.jinritemai.com', 'jinritemai.com'],
};

export class MarketplaceWebAdapter implements SourceAdapter {
  constructor(
    private readonly platform: MarketplaceWebPlatform,
    private readonly fetcher: TextFetcher = new FetchTextClient(),
  ) {}

  async fetch(task: MonitorTask): Promise<NormalizedEvent[]> {
    const url = normalizeMarketplaceUrl(this.platform, task.source.target);
    const text = await this.fetcher.fetchText(url);
    return [normalizeMarketplacePage(this.platform, url, text)];
  }
}

export function normalizeMarketplaceUrl(platform: MarketplaceWebPlatform, value: string): string {
  const trimmed = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${platform} target must be an http/https product or public page URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${platform} target must be an http/https product or public page URL`);
  }
  const hostname = parsed.hostname.toLocaleLowerCase();
  const allowedHosts = PLATFORM_HOSTS[platform];
  if (!allowedHosts.some((host) => hostname === host || hostname.endsWith(`.${host}`))) {
    throw new Error(`${platform} target host is not supported for this platform`);
  }
  parsed.hash = '';
  return parsed.toString();
}

export function normalizeMarketplacePage(
  platform: MarketplaceWebPlatform,
  url: string,
  text: string,
): NormalizedEvent {
  const normalizedText = text.replace(/\s+/g, ' ').trim();
  const hash = createHash('sha256').update(`${url}\n${normalizedText}`).digest('hex').slice(0, 16);
  const capturedAt = new Date().toISOString();
  return {
    eventId: `${platform}:web:${hash}`,
    source: platform,
    sourceItemId: url,
    title: titleFromText(text) ?? url,
    body: text.slice(0, 2000),
    url,
    capturedAt,
    metadata: {
      sourceAdapter: 'marketplace-web',
      contentHash: hash,
      length: text.length,
      mode: 'public_page_change',
    },
  };
}

export function marketplaceWebPlatforms(): MarketplaceWebPlatform[] {
  return Object.keys(PLATFORM_HOSTS) as MarketplaceWebPlatform[];
}

function titleFromText(text: string): string | undefined {
  return text.split(/\r?\n/).map((line) => line.trim()).find(Boolean)?.slice(0, 160);
}
