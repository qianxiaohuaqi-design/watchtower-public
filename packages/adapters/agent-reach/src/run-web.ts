import { resolve } from 'node:path';
import { WebPageAdapter } from './web.js';
import { runDevTask } from './dev-runner.js';

const url = process.argv[2] ?? 'https://example.com/';
const dataDir = resolve(process.env.WATCHTOWER_DATA_DIR ?? resolve(process.env.INIT_CWD ?? process.cwd(), 'data/dev-agent-reach'));

await runDevTask({
  dataDir,
  sourceType: 'agent-reach:web',
  target: url,
  name: `网页变化：${url}`,
  adapter: new WebPageAdapter(),
});
