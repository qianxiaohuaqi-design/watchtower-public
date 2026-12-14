import type { SourceAdapter } from '@watchtower-mcp/core';
import {
  AgentReachXiaohongshuAdapter,
  BilibiliAdapter,
  GithubAdapter,
  MarketplaceWebAdapter,
  OpenCliBilibiliSearchClient,
  OpenCliXiaohongshuSearchClient,
  OpenCliSocialAdapter,
  RssAdapter,
  V2exAdapter,
  WebPageAdapter,
  YoutubeAdapter,
} from '@watchtower-mcp/agent-reach-adapter';

export const SOURCE_ALIASES = {
  xiaohongshu: 'agent-reach:xiaohongshu',
  xhs: 'agent-reach:xiaohongshu',
  bilibili: 'agent-reach:bilibili',
  bili: 'agent-reach:bilibili',
  rss: 'agent-reach:rss',
  web: 'agent-reach:web',
  webpage: 'agent-reach:web',
  v2ex: 'agent-reach:v2ex',
  github: 'agent-reach:github',
  gh: 'agent-reach:github',
  youtube: 'agent-reach:youtube',
  yt: 'agent-reach:youtube',
  twitter: 'agent-reach:twitter',
  x: 'agent-reach:twitter',
  reddit: 'agent-reach:reddit',
  facebook: 'agent-reach:facebook',
  instagram: 'agent-reach:instagram',
  xueqiu: 'agent-reach:xueqiu',
  douyin: 'agent-reach:douyin',
  dy: 'agent-reach:douyin',
  taobao: 'agent-reach:taobao',
  tb: 'agent-reach:taobao',
  tmall: 'agent-reach:tmall',
  weidian: 'agent-reach:weidian',
  wd: 'agent-reach:weidian',
  'douyin-shop': 'agent-reach:douyin-shop',
  douyinshop: 'agent-reach:douyin-shop',
} as const;

export type SourceAlias = keyof typeof SOURCE_ALIASES;

export function normalizeSourceType(sourceType: string): string {
  const key = sourceType.trim().toLocaleLowerCase() as SourceAlias;
  return SOURCE_ALIASES[key] ?? sourceType.trim();
}

export function createDefaultAdapters(): Record<string, SourceAdapter> {
  return {
    'agent-reach:xiaohongshu': new AgentReachXiaohongshuAdapter(new OpenCliXiaohongshuSearchClient()),
    'agent-reach:bilibili': new BilibiliAdapter(new OpenCliBilibiliSearchClient()),
    'agent-reach:rss': new RssAdapter(),
    'agent-reach:web': new WebPageAdapter(),
    'agent-reach:v2ex': new V2exAdapter(),
    'agent-reach:github': new GithubAdapter(),
    'agent-reach:youtube': new YoutubeAdapter(),
    'agent-reach:twitter': new OpenCliSocialAdapter('twitter'),
    'agent-reach:reddit': new OpenCliSocialAdapter('reddit'),
    'agent-reach:facebook': new OpenCliSocialAdapter('facebook'),
    'agent-reach:instagram': new OpenCliSocialAdapter('instagram'),
    'agent-reach:xueqiu': new OpenCliSocialAdapter('xueqiu'),
    'agent-reach:douyin': new OpenCliSocialAdapter('douyin'),
    'agent-reach:taobao': new MarketplaceWebAdapter('taobao'),
    'agent-reach:tmall': new MarketplaceWebAdapter('tmall'),
    'agent-reach:weidian': new MarketplaceWebAdapter('weidian'),
    'agent-reach:douyin-shop': new MarketplaceWebAdapter('douyin-shop'),
  };
}

export function supportedSourceTypes(): string[] {
  return [...new Set([...Object.keys(SOURCE_ALIASES), ...Object.values(SOURCE_ALIASES)])].sort();
}
