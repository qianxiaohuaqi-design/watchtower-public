import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AgentReachXiaohongshuAdapter,
  OpenCliXiaohongshuSearchClient,
  normalizeAgentReachXhsResult,
  parseXiaohongshuTarget,
  xiaohongshuReadCommandArgs,
  type CommandRunner,
  type AgentReachXhsClient,
} from '../src/index.js';
import type { MonitorTask } from '@watchtower-mcp/core';

test('normalizes Agent-Reach formatted XiaoHongShu note', () => {
  const events = normalizeAgentReachXhsResult({
    id: 'abc123',
    title: '测试笔记',
    desc: '这里有柔造码 RZF123',
    type: 'normal',
    time: 1787241600,
    user: { nickname: '小红', user_id: 'u123' },
    liked_count: '100',
    collected_count: '50',
    comment_count: '20',
    share_count: '10',
    images: ['https://img.example.com/1.jpg'],
    tags: ['兑换', '柔造码'],
    comments: [{ content: '评论区也有码', user: '路人甲', like_count: 5 }],
  });

  assert.equal(events.length, 1);
  assert.equal(events[0]?.eventId, 'xiaohongshu:abc123');
  assert.equal(events[0]?.source, 'xiaohongshu');
  assert.equal(events[0]?.author, '小红');
  assert.equal(events[0]?.body, '这里有柔造码 RZF123');
  assert.deepEqual(events[0]?.imageUrls, ['https://img.example.com/1.jpg']);
  assert.equal(events[0]?.comments?.[0]?.body, '评论区也有码');
  assert.equal(events[0]?.metadata?.sourceAdapter, 'agent-reach');
});

test('normalizes search result wrappers', () => {
  const events = normalizeAgentReachXhsResult({
    data: {
      items: [
        { id: 'one', title: '第一条' },
        { note_id: 'two', content: '第二条' },
      ],
    },
  });

  assert.deepEqual(events.map((event) => event.sourceItemId), ['one', 'two']);
});

test('Xiaohongshu fallback IDs use stable SHA-256 content fields', () => {
  const first = normalizeAgentReachXhsResult([{ title: '无 id 笔记', desc: '柔造码', liked_count: 1 }]);
  const second = normalizeAgentReachXhsResult([{ title: '无 id 笔记', desc: '柔造码', liked_count: 999 }]);

  assert.match(first[0]?.eventId ?? '', /^xiaohongshu:fallback-[a-f0-9]{64}$/);
  assert.equal(first[0]?.eventId, second[0]?.eventId);
});

test('normalizes OpenCLI search rows with note id from url', () => {
  const events = normalizeAgentReachXhsResult([{
    rank: 1,
    title: '搜索结果',
    author: '作者A',
    likes: '12',
    published_at: '2026-08-21',
    url: 'https://www.xiaohongshu.com/search_result/69d6fc08000000001f007646?xsec_token=secret',
  }]);

  assert.equal(events[0]?.eventId, 'xiaohongshu:69d6fc08000000001f007646');
  assert.equal(events[0]?.sourceItemId, '69d6fc08000000001f007646');
  assert.equal(events[0]?.author, '作者A');
  assert.equal(events[0]?.url, 'https://www.xiaohongshu.com/explore/69d6fc08000000001f007646');
  assert.equal(events[0]?.metadata?.likedCount, '12');
});

test('adapter delegates fetching to injected client', async () => {
  const client: AgentReachXhsClient = {
    async search() {
      return [{ id: 'abc123', title: '新内容' }];
    },
  };
  const adapter = new AgentReachXiaohongshuAdapter(client);
  const events = await adapter.fetch(task());

  assert.equal(events.length, 1);
  assert.equal(events[0]?.sourceItemId, 'abc123');
});

test('OpenCLI search client uses read-only search command', async () => {
  const calls: Array<{ file: string; args: string[] }> = [];
  const runner: CommandRunner = async (file, args) => {
    calls.push({ file, args });
    return {
      stdout: JSON.stringify([{ id: 'abc123', title: '新内容' }]),
      stderr: '',
    };
  };
  const client = new OpenCliXiaohongshuSearchClient({
    opencliBin: 'opencli-test',
    limit: 3,
    runner,
  });

  const raw = await client.search(task());

  assert.deepEqual(raw, [{ id: 'abc123', title: '新内容' }]);
  assert.deepEqual(calls, [{
    file: 'opencli-test',
    args: ['xiaohongshu', 'search', '柔造码', '--limit', '3', '-f', 'json', '--site-session', 'persistent'],
  }]);
});

test('OpenCLI user lookup falls back to read-only search when profile rows are unavailable', async () => {
  const calls: Array<{ file: string; args: string[] }> = [];
  const runner: CommandRunner = async (file, args) => {
    calls.push({ file, args });
    if (args[1] === 'user') {
      const error = new Error('Command failed');
      Object.assign(error, {
        stdout: 'ok: false\nerror:\n  code: EMPTY_RESULT\n  message: xiaohongshu user returned no data',
        stderr: '',
      });
      throw error;
    }
    return {
      stdout: JSON.stringify([{ id: 'fallback-note', title: '🥚' }]),
      stderr: '',
    };
  };
  const client = new OpenCliXiaohongshuSearchClient({
    opencliBin: 'opencli-test',
    limit: 5,
    runner,
  });

  const raw = await client.search({
    ...task(),
    source: { type: 'agent-reach:xiaohongshu', target: 'user:1588594112' },
  });

  assert.deepEqual(raw, [{ id: 'fallback-note', title: '🥚' }]);
  assert.deepEqual(calls, [
    {
      file: 'opencli-test',
      args: ['xiaohongshu', 'user', '1588594112', '--limit', '5', '-f', 'json', '--site-session', 'persistent'],
    },
    {
      file: 'opencli-test',
      args: ['xiaohongshu', 'search', '1588594112', '--limit', '5', '-f', 'json', '--site-session', 'persistent'],
    },
  ]);
});

test('OpenCLI user lookup falls back to search when profile navigation is rejected', async () => {
  const calls: Array<{ file: string; args: string[] }> = [];
  const runner: CommandRunner = async (file, args) => {
    calls.push({ file, args });
    if (args[1] === 'user') {
      const error = new Error('Command failed');
      Object.assign(error, {
        stdout: 'ok: false\nerror:\n  code: UNKNOWN\n  message: Navigation rejected.',
        stderr: '',
      });
      throw error;
    }
    return {
      stdout: JSON.stringify([{ id: 'fallback-note', title: '🥚' }]),
      stderr: '',
    };
  };
  const client = new OpenCliXiaohongshuSearchClient({
    opencliBin: 'opencli-test',
    limit: 5,
    runner,
  });

  const raw = await client.search({
    ...task(),
    source: { type: 'agent-reach:xiaohongshu', target: 'user:1588594112' },
  });

  assert.deepEqual(raw, [{ id: 'fallback-note', title: '🥚' }]);
  assert.deepEqual(calls, [
    {
      file: 'opencli-test',
      args: ['xiaohongshu', 'user', '1588594112', '--limit', '5', '-f', 'json', '--site-session', 'persistent'],
    },
    {
      file: 'opencli-test',
      args: ['xiaohongshu', 'search', '1588594112', '--limit', '5', '-f', 'json', '--site-session', 'persistent'],
    },
  ]);
});

test('OpenCLI user lookup surfaces auth errors instead of falling back to search', async () => {
  const calls: Array<{ file: string; args: string[] }> = [];
  const runner: CommandRunner = async (file, args) => {
    calls.push({ file, args });
    if (args[1] === 'user') {
      const error = new Error('Command failed');
      Object.assign(error, {
        stdout: 'ok: false\nerror:\n  code: AUTH_REQUIRED\n  message: Xiaohongshu profile requires login (page redirected to /login)',
        stderr: '',
      });
      throw error;
    }
    throw new Error('search fallback should not run');
  };
  const client = new OpenCliXiaohongshuSearchClient({
    opencliBin: 'opencli-test',
    limit: 5,
    runner,
  });

  await assert.rejects(
    () => client.search({
      ...task(),
      source: { type: 'agent-reach:xiaohongshu', target: 'user:26882426746' },
    }),
    /AUTH_REQUIRED: 小红书登录状态失效/,
  );

  assert.deepEqual(calls, [
    {
      file: 'opencli-test',
      args: ['xiaohongshu', 'user', '26882426746', '--limit', '5', '-f', 'json', '--site-session', 'persistent'],
    },
  ]);
});

test('Xiaohongshu target variants map to read-only commands', () => {
  assert.deepEqual(parseXiaohongshuTarget('柔造码'), { kind: 'search', value: '柔造码' });
  assert.deepEqual(parseXiaohongshuTarget('search:柔造码'), { kind: 'search', value: '柔造码' });
  assert.deepEqual(parseXiaohongshuTarget('user:1588594112'), { kind: 'user', value: '1588594112' });
  assert.deepEqual(parseXiaohongshuTarget('feed'), { kind: 'feed', value: '' });
  assert.deepEqual(xiaohongshuReadCommandArgs('user:1588594112', 3), [
    'xiaohongshu',
    'user',
    '1588594112',
    '--limit',
    '3',
    '-f',
    'json',
  ]);
});

function task(): MonitorTask {
  return {
    id: 'task-1',
    name: 'Agent-Reach 小红书 Spike',
    enabled: true,
    source: { type: 'agent-reach:xiaohongshu', target: '柔造码' },
    schedule: { intervalMs: 60_000 },
    filters: { keywords: ['柔造码'] },
    scan: { body: true, comments: true, images: false, ocr: false },
    ai: { strategy: 'rules_only' },
    notification: { channel: 'fake' },
    createdAt: '2026-08-21T00:00:00.000Z',
    updatedAt: '2026-08-21T00:00:00.000Z',
  };
}
