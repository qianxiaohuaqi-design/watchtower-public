import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BilibiliAdapter,
  normalizeBilibiliSearchResult,
  normalizeRssFeed,
  normalizeV2exTopics,
  normalizeWebPage,
  FetchTextClient,
  GithubAdapter,
  YoutubeAdapter,
  bilibiliReadCommandArgs,
  OpenCliBilibiliSearchClient,
  normalizeGithubItems,
  normalizeYoutubeItems,
  normalizeYoutubeTarget,
  parseYtDlpJsonLines,
  parseGithubTarget,
  parseBilibiliTarget,
  OpenCliSocialAdapter,
  normalizeOpenCliSocialRows,
  parseOpenCliSocialTarget,
  MarketplaceWebAdapter,
  normalizeMarketplacePage,
  normalizeMarketplaceUrl,
  xiaohongshuReadCommandArgs,
  parseXiaohongshuTarget,
  createQueuedRunner,
  isOpenCliInvocation,
} from '../src/index.js';
import type { MonitorTask } from '@watchtower-mcp/core';

test('normalizes OpenCLI Bilibili search rows', () => {
  const events = normalizeBilibiliSearchResult([
    {
      rank: 1,
      title: '从 LLM 到 Agent Skill',
      author: '马克的技术工作坊',
      score: 1714503,
      url: 'https://www.bilibili.com/video/BV1E7wtzaEdq',
    },
  ]);

  assert.equal(events[0]?.eventId, 'bilibili:BV1E7wtzaEdq');
  assert.equal(events[0]?.source, 'bilibili');
  assert.equal(events[0]?.author, '马克的技术工作坊');
  assert.equal(events[0]?.url, 'https://www.bilibili.com/video/BV1E7wtzaEdq');
});

test('Bilibili fallback IDs use stable content instead of dynamic counters', () => {
  const first = normalizeBilibiliSearchResult([{ title: '无 BV 结果', author: 'alice', score: 1 }]);
  const second = normalizeBilibiliSearchResult([{ title: '无 BV 结果', author: 'alice', score: 999 }]);

  assert.match(first[0]?.eventId ?? '', /^bilibili:fallback-[a-f0-9]{64}$/);
  assert.equal(first[0]?.eventId, second[0]?.eventId);
});

test('cleans Bilibili URLs before storing them', () => {
  const events = normalizeBilibiliSearchResult([
    {
      title: '带查询参数的视频',
      url: 'https://www.bilibili.com/video/BV1E7wtzaEdq?spm_id_from=333#reply',
    },
  ]);

  assert.equal(events[0]?.eventId, 'bilibili:BV1E7wtzaEdq');
  assert.equal(events[0]?.url, 'https://www.bilibili.com/video/BV1E7wtzaEdq');
});

test('Bilibili adapter delegates search to injected client', async () => {
  const adapter = new BilibiliAdapter({
    async search() {
      return [{ title: 'AI 视频', url: 'https://www.bilibili.com/video/BV1234567890' }];
    },
  });

  const events = await adapter.fetch(task('agent-reach:bilibili', 'AI'));

  assert.equal(events.length, 1);
  assert.equal(events[0]?.sourceItemId, 'BV1234567890');
});

test('OpenCLI Bilibili client uses read-only search command', async () => {
  const calls: Array<{ file: string; args: string[] }> = [];
  const client = new OpenCliBilibiliSearchClient({
    opencliBin: 'opencli-test',
    runner: async (file, args) => {
      calls.push({ file, args });
      return { stdout: '[]', stderr: '' };
    },
  });

  await client.search(task('agent-reach:bilibili', 'AI'));

  assert.deepEqual(calls[0]?.args, ['bilibili', 'search', 'AI', '-f', 'json']);
});

test('OpenCLI command runner serializes browser-backed commands globally', async () => {
  const starts: string[] = [];
  const releases: Array<() => void> = [];
  const runner = createQueuedRunner(async (_file, args) => {
    starts.push(args.at(-1) ?? '');
    await new Promise<void>((resolve) => releases.push(resolve));
    return { stdout: '[]', stderr: '' };
  }, () => true);

  const first = runner('opencli', ['xiaohongshu', 'search', 'first'], { timeout: 1000, maxBuffer: 1000 });
  const second = runner('opencli', ['bilibili', 'search', 'second'], { timeout: 1000, maxBuffer: 1000 });

  await waitFor(() => starts.length === 1);
  assert.deepEqual(starts, ['first']);

  releases.shift()?.();
  await waitFor(() => starts.length === 2);
  assert.deepEqual(starts, ['first', 'second']);

  releases.shift()?.();
  await Promise.all([first, second]);
});

test('OpenCLI queue does not serialize non-OpenCLI commands', async () => {
  let active = 0;
  let maxActive = 0;
  const releases: Array<() => void> = [];
  const runner = createQueuedRunner(async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise<void>((resolve) => releases.push(resolve));
    active -= 1;
    return { stdout: 'ok', stderr: '' };
  }, isOpenCliInvocation);

  const first = runner('curl', ['https://example.com/a'], { timeout: 1000, maxBuffer: 1000 });
  const second = runner('curl', ['https://example.com/b'], { timeout: 1000, maxBuffer: 1000 });

  await waitFor(() => releases.length === 2);
  releases.splice(0).forEach((release) => release());
  await Promise.all([first, second]);

  assert.equal(maxActive, 2);
});

test('OpenCLI invocation detection covers shell and Windows node entrypoint forms', () => {
  assert.equal(isOpenCliInvocation('opencli', ['xiaohongshu', 'search', 'cod']), true);
  assert.equal(isOpenCliInvocation('opencli.cmd', ['bilibili', 'hot']), true);
  assert.equal(
    isOpenCliInvocation('node.exe', ['C:\\Dev\\AppData\\Roaming\\npm\\node_modules\\@jackwener\\opencli\\dist\\src\\main.js', 'xiaohongshu', 'feed']),
    true,
  );
  assert.equal(isOpenCliInvocation('curl', ['https://example.com']), false);
});

test('Bilibili target variants map to read-only commands', () => {
  assert.deepEqual(parseBilibiliTarget('hot'), { kind: 'hot', value: '' });
  assert.deepEqual(parseBilibiliTarget('ranking'), { kind: 'ranking', value: '' });
  assert.deepEqual(parseBilibiliTarget('video:BV1E7wtzaEdq'), { kind: 'video', value: 'BV1E7wtzaEdq' });
  assert.deepEqual(parseBilibiliTarget('user-videos:12345'), { kind: 'user-videos', value: '12345' });
  assert.deepEqual(bilibiliReadCommandArgs('hot'), ['bilibili', 'hot', '-f', 'json']);
  assert.deepEqual(bilibiliReadCommandArgs('search:AI'), ['bilibili', 'search', 'AI', '-f', 'json']);
});

test('normalizes RSS feed entries', () => {
  const events = normalizeRssFeed(`
    <rss><channel><item>
      <title><![CDATA[新品上架]]></title>
      <link>https://example.com/item?id=1</link>
      <guid>item-1</guid>
      <pubDate>Sat, 22 Aug 2026 01:00:00 GMT</pubDate>
      <description>库存恢复</description>
    </item></channel></rss>
  `);

  assert.equal(events.length, 1);
  assert.equal(events[0]?.source, 'rss');
  assert.equal(events[0]?.title, '新品上架');
  assert.equal(events[0]?.url, 'https://example.com/item?id=1');
});

test('RSS fallback IDs use SHA-256 when guid/link are missing', () => {
  const events = normalizeRssFeed(`
    <rss><channel><item>
      <title>无链接条目</title>
      <description>只有正文</description>
    </item></channel></rss>
  `);

  assert.match(events[0]?.eventId ?? '', /^rss:[a-f0-9]{64}$/);
  assert.match(events[0]?.sourceItemId ?? '', /^fallback-[a-f0-9]{64}$/);
});

test('FetchTextClient rejects non-http URLs', async () => {
  const client = new FetchTextClient({
    runner: async () => {
      throw new Error('runner should not be called');
    },
  });

  await assert.rejects(() => client.fetchText('file:///C:/secret.txt'), /http\/https/);
});

test('FetchTextClient rejects loopback and private network URLs', async () => {
  const client = new FetchTextClient({
    runner: async () => {
      throw new Error('runner should not be called');
    },
  });

  for (const url of [
    'http://localhost/feed.xml',
    'http://127.0.0.1/feed.xml',
    'http://10.0.0.5/feed.xml',
    'http://172.16.0.5/feed.xml',
    'http://192.168.1.5/feed.xml',
    'http://169.254.169.254/latest/meta-data',
    'http://[::1]/feed.xml',
    'http://[fd00::1]/feed.xml',
  ]) {
    await assert.rejects(() => client.fetchText(url), /public http\/https/);
  }
});

test('FetchTextClient falls back to node fetch when curl fails', async () => {
  const client = new FetchTextClient({
    runner: async () => {
      throw new Error('curl TLS failed');
    },
    fetchFn: async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return 'fallback body';
      },
    }),
  });

  assert.equal(await client.fetchText('https://example.com/'), 'fallback body');
});

test('FetchTextClient limits node fetch fallback response size', async () => {
  const client = new FetchTextClient({
    runner: async () => {
      throw new Error('curl TLS failed');
    },
    fetchFn: async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      async text() {
        return 'x'.repeat(5 * 1024 * 1024 + 1);
      },
    }),
  });

  await assert.rejects(() => client.fetchText('https://example.com/'), /body is too large/);
});

test('FetchTextClient reports both curl and fetch failures', async () => {
  const client = new FetchTextClient({
    runner: async () => {
      throw new Error('curl TLS failed');
    },
    fetchFn: async () => ({
      ok: false,
      status: 503,
      statusText: 'Service Unavailable',
      async text() {
        return '';
      },
    }),
  });

  await assert.rejects(
    () => client.fetchText('https://example.com/'),
    /curl=curl TLS failed; fetch=HTTP 503 Service Unavailable/,
  );
});

test('normalizes web page content into content-hash event', () => {
  const first = normalizeWebPage('https://example.com/product', 'Product\nPrice: 99');
  const second = normalizeWebPage('https://example.com/product', 'Product\nPrice: 99');
  const changed = normalizeWebPage('https://example.com/product', 'Product\nPrice: 88');

  assert.equal(first.eventId, second.eventId);
  assert.notEqual(first.eventId, changed.eventId);
  assert.equal(first.source, 'web');
});

test('normalizes V2EX public API topics', () => {
  const events = normalizeV2exTopics([
    {
      id: 123,
      title: '有没有好用的监控工具',
      url: 'https://www.v2ex.com/t/123',
      created: 1787337600,
      replies: 8,
      member: { username: 'alice' },
      node: { name: 'tech' },
    },
  ]);

  assert.equal(events[0]?.eventId, 'v2ex:123');
  assert.equal(events[0]?.author, 'alice');
  assert.equal(events[0]?.metadata?.node, 'tech');
});

test('V2EX fallback IDs are stable when counters change', () => {
  const first = normalizeV2exTopics([{ title: '没有 id 的主题', content: '正文', replies: 1 }]);
  const second = normalizeV2exTopics([{ title: '没有 id 的主题', content: '正文', replies: 99 }]);

  assert.match(first[0]?.eventId ?? '', /^v2ex:fallback-[a-f0-9]{64}$/);
  assert.equal(first[0]?.eventId, second[0]?.eventId);
});

test('parses GitHub target variants', () => {
  assert.deepEqual(parseGithubTarget('openai/openai-node'), {
    kind: 'releases',
    owner: 'openai',
    repo: 'openai-node',
  });
  assert.deepEqual(parseGithubTarget('issues:https://github.com/openai/openai-node'), {
    kind: 'issues',
    owner: 'openai',
    repo: 'openai-node',
  });
});

test('normalizes GitHub release rows', () => {
  const events = normalizeGithubItems([
    {
      id: 1,
      tag_name: 'v1.0.0',
      name: 'Version 1.0.0',
      html_url: 'https://github.com/acme/tool/releases/tag/v1.0.0?utm=1',
      published_at: '2026-08-22T00:00:00Z',
      author: { login: 'alice' },
    },
  ], { kind: 'releases', owner: 'acme', repo: 'tool' });

  assert.equal(events[0]?.eventId, 'github:releases:acme/tool:1');
  assert.equal(events[0]?.source, 'github');
  assert.equal(events[0]?.title, 'Version 1.0.0');
  assert.equal(events[0]?.author, 'alice');
  assert.equal(events[0]?.url, 'https://github.com/acme/tool/releases/tag/v1.0.0');
});

test('GitHub fallback IDs are SHA-256 and ignore dynamic run numbers', () => {
  const first = normalizeGithubItems([{ name: 'nightly', status: 'queued', run_number: 1 }], { kind: 'actions', owner: 'acme', repo: 'tool' });
  const second = normalizeGithubItems([{ name: 'nightly', status: 'queued', run_number: 2 }], { kind: 'actions', owner: 'acme', repo: 'tool' });

  assert.match(first[0]?.eventId ?? '', /^github:actions:acme\/tool:fallback-[a-f0-9]{64}$/);
  assert.equal(first[0]?.eventId, second[0]?.eventId);
});

test('GitHub adapter delegates to public API fetcher', async () => {
  const urls: string[] = [];
  const adapter = new GithubAdapter({
    async fetchJson(url) {
      urls.push(url);
      return [{ id: 2, title: 'Bug fix', html_url: 'https://github.com/acme/tool/issues/2' }];
    },
  });

  const events = await adapter.fetch(task('agent-reach:github', 'issues:acme/tool'));

  assert.equal(urls[0], 'https://api.github.com/repos/acme/tool/issues?state=open&per_page=30');
  assert.equal(events[0]?.eventId, 'github:issues:acme/tool:2');
});

test('normalizes YouTube target and JSON lines', () => {
  assert.equal(normalizeYoutubeTarget('search:OpenAI', 3), 'ytsearch3:OpenAI');
  assert.equal(
    normalizeYoutubeTarget('https://www.youtube.com/watch?v=dQw4w9WgXcQ', 3),
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  );
  assert.deepEqual(parseYtDlpJsonLines('{"id":"a"}\n{"id":"b"}\n'), [{ id: 'a' }, { id: 'b' }]);
});

test('normalizes YouTube metadata rows', () => {
  const events = normalizeYoutubeItems([
    {
      id: 'abc123',
      title: 'OpenAI demo',
      uploader: 'OpenAI',
      webpage_url: 'https://www.youtube.com/watch?v=abc123&list=ignored',
      upload_date: '20260822',
      duration: 120,
    },
  ]);

  assert.equal(events[0]?.eventId, 'youtube:abc123');
  assert.equal(events[0]?.source, 'youtube');
  assert.equal(events[0]?.author, 'OpenAI');
  assert.equal(events[0]?.url, 'https://www.youtube.com/watch?v=abc123');
});

test('YouTube fallback IDs are SHA-256 and ignore view counters', () => {
  const first = normalizeYoutubeItems([{ title: '视频标题', uploader: 'alice', view_count: 1 }]);
  const second = normalizeYoutubeItems([{ title: '视频标题', uploader: 'alice', view_count: 999 }]);

  assert.match(first[0]?.eventId ?? '', /^youtube:fallback-[a-f0-9]{64}$/);
  assert.equal(first[0]?.eventId, second[0]?.eventId);
});

test('YouTube adapter uses injected read-only client', async () => {
  const adapter = new YoutubeAdapter({
    async fetch() {
      return [{ id: 'abc123', title: 'OpenAI demo' }];
    },
  });

  const events = await adapter.fetch(task('agent-reach:youtube', 'search:OpenAI'));

  assert.equal(events[0]?.eventId, 'youtube:abc123');
});

test('OpenCLI social targets map only to whitelisted read commands', () => {
  assert.deepEqual(parseOpenCliSocialTarget('twitter', 'tweets:openai'), { command: 'tweets', args: ['openai'] });
  assert.deepEqual(parseOpenCliSocialTarget('reddit', 'subreddit:LocalLLaMA'), { command: 'subreddit', args: ['LocalLLaMA'] });
  assert.deepEqual(parseOpenCliSocialTarget('facebook', 'groups'), { command: 'groups', args: [] });
  assert.deepEqual(parseOpenCliSocialTarget('instagram', 'user:nasa'), { command: 'user', args: ['nasa'] });
  assert.deepEqual(parseOpenCliSocialTarget('xueqiu', 'stock:NVDA'), { command: 'stock', args: ['NVDA'] });
  assert.deepEqual(parseOpenCliSocialTarget('douyin', 'user-videos:SEC_UID'), { command: 'user-videos', args: ['SEC_UID'] });
  assert.deepEqual(parseOpenCliSocialTarget('douyin', 'activities'), { command: 'activities', args: [] });
  assert.throws(() => parseOpenCliSocialTarget('twitter', 'post:hello'), /target kind/);
});

test('normalizes OpenCLI social rows', () => {
  const events = normalizeOpenCliSocialRows([
    {
      id: 'post-1',
      title: 'Interesting thread',
      author: 'alice',
      url: 'https://www.reddit.com/r/test/comments/post-1?utm=1',
      score: 42,
    },
  ], 'reddit', 'subreddit');

  assert.equal(events[0]?.eventId, 'reddit:subreddit:post-1');
  assert.equal(events[0]?.source, 'reddit');
  assert.equal(events[0]?.author, 'alice');
});

test('OpenCLI social fallback IDs are SHA-256 and ignore engagement counters', () => {
  const first = normalizeOpenCliSocialRows([{ title: '帖子', author: 'alice', score: 1 }], 'reddit', 'subreddit');
  const second = normalizeOpenCliSocialRows([{ title: '帖子', author: 'alice', score: 999 }], 'reddit', 'subreddit');

  assert.match(first[0]?.eventId ?? '', /^reddit:subreddit:fallback-[a-f0-9]{64}$/);
  assert.equal(first[0]?.eventId, second[0]?.eventId);
});

test('OpenCLI social adapter delegates to read-only command', async () => {
  const calls: Array<{ file: string; args: string[] }> = [];
  const adapter = new OpenCliSocialAdapter('reddit', {
    opencliBin: 'opencli-test',
    runner: async (file, args) => {
      calls.push({ file, args });
      return { stdout: '[{"id":"post-1","title":"Hello"}]', stderr: '' };
    },
  });

  const events = await adapter.fetch(task('agent-reach:reddit', 'subreddit:LocalLLaMA'));

  assert.deepEqual(calls[0]?.args, ['reddit', 'subreddit', 'LocalLLaMA', '-f', 'json']);
  assert.equal(events[0]?.eventId, 'reddit:subreddit:post-1');
});

test('OpenCLI social adapter surfaces command auth errors with login guidance', async () => {
  const adapter = new OpenCliSocialAdapter('instagram', {
    opencliBin: 'opencli-test',
    runner: async () => {
      const error = new Error('AUTH_REQUIRED') as Error & { stdout?: string };
      error.stdout = 'please login at /login';
      throw error;
    },
  });

  await assert.rejects(
    () => adapter.fetch(task('agent-reach:instagram', 'user:nasa')),
    (error) => {
      assert.match(String((error as Error).message), /AUTH_REQUIRED: instagram 登录状态失效/);
      assert.match(String((error as Error).message), /OpenCLI Browser/);
      assert.match(String((error as Error).message), /不会自动保存 Cookie/);
      return true;
    },
  );
});

test('OpenCLI social adapter treats login-wall output as auth required', async () => {
  const adapter = new OpenCliSocialAdapter('douyin', {
    opencliBin: 'opencli-test',
    runner: async () => ({
      stdout: '<html><a href="/login">请登录后继续</a></html>',
      stderr: '',
    }),
  });

  await assert.rejects(
    () => adapter.fetch(task('agent-reach:douyin', 'user-videos:SEC_UID')),
    /AUTH_REQUIRED: douyin 登录状态失效/,
  );
});

test('Xiaohongshu expanded targets remain read-only and reject unsafe note URLs', () => {
  assert.deepEqual(parseXiaohongshuTarget('topic:#柔造码'), { kind: 'topic', value: '柔造码' });
  assert.deepEqual(parseXiaohongshuTarget('note:66abcdef1234567890abcdef'), { kind: 'note', value: '66abcdef1234567890abcdef' });
  assert.deepEqual(parseXiaohongshuTarget('comments:66abcdef1234567890abcdef'), { kind: 'comments', value: '66abcdef1234567890abcdef' });
  assert.deepEqual(xiaohongshuReadCommandArgs('comments:66abcdef1234567890abcdef', 5), [
    'xiaohongshu',
    'comments',
    '66abcdef1234567890abcdef',
    '--limit',
    '5',
    '-f',
    'json',
  ]);
  assert.throws(() => parseXiaohongshuTarget('note:https://www.xiaohongshu.com/explore/66abcdef1234567890abcdef?xsec_token=secret'), /clean note id/);
});

test('marketplace web adapter normalizes supported public URLs only', async () => {
  assert.equal(
    normalizeMarketplaceUrl('taobao', 'https://item.taobao.com/item.htm?id=1#detail'),
    'https://item.taobao.com/item.htm?id=1',
  );
  assert.throws(() => normalizeMarketplaceUrl('taobao', 'https://example.com/item'), /host/);

  const event = normalizeMarketplacePage('weidian', 'https://weidian.com/item.html?itemID=1', '商品\n价格 99');
  assert.equal(event.source, 'weidian');
  assert.equal(event.metadata?.mode, 'public_page_change');

  const adapter = new MarketplaceWebAdapter('douyin-shop', {
    async fetchText(url) {
      assert.equal(url, 'https://haohuo.jinritemai.com/views/product/item2?id=1');
      return '抖音商城商品页';
    },
  });
  const events = await adapter.fetch(task('agent-reach:douyin-shop', 'https://haohuo.jinritemai.com/views/product/item2?id=1'));
  assert.equal(events[0]?.source, 'douyin-shop');
});

function task(sourceType: string, target: string): MonitorTask {
  return {
    id: 'task',
    name: 'task',
    enabled: true,
    source: { type: sourceType, target },
    schedule: { intervalMs: 60_000 },
    filters: { keywords: [] },
    scan: { body: true, comments: false, images: false, ocr: false },
    ai: { strategy: 'rules_only' },
    notification: { channel: 'noop' },
    createdAt: '2026-08-22T00:00:00.000Z',
    updatedAt: '2026-08-22T00:00:00.000Z',
  };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for condition');
}
