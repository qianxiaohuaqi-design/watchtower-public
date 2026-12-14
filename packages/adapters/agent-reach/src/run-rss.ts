import { resolve } from 'node:path';
import { RssAdapter } from './rss.js';
import { runDevTask } from './dev-runner.js';

const feedUrl = process.argv[2] ?? 'https://www.v2ex.com/index.xml';
const dataDir = resolve(process.env.WATCHTOWER_DATA_DIR ?? resolve(process.env.INIT_CWD ?? process.cwd(), 'data/dev-agent-reach'));

await runDevTask({
  dataDir,
  sourceType: 'agent-reach:rss',
  target: feedUrl,
  name: `RSS 订阅：${feedUrl}`,
  adapter: new RssAdapter(),
});
