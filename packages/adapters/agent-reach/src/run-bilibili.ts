import { resolve } from 'node:path';
import { BilibiliAdapter, OpenCliBilibiliSearchClient } from './bilibili.js';
import { runDevTask } from './dev-runner.js';

const query = process.argv[2] ?? 'AI';
const dataDir = resolve(process.env.WATCHTOWER_DATA_DIR ?? resolve(process.env.INIT_CWD ?? process.cwd(), 'data/dev-agent-reach'));

await runDevTask({
  dataDir,
  sourceType: 'agent-reach:bilibili',
  target: query,
  name: `OpenCLI B站搜索：${query}`,
  adapter: new BilibiliAdapter(new OpenCliBilibiliSearchClient()),
});
