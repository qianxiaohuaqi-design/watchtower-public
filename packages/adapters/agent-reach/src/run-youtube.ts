import { resolve } from 'node:path';
import { runDevTask } from './dev-runner.js';
import { YoutubeAdapter } from './youtube.js';

const target = process.argv.slice(2).join(' ').trim() || 'search:OpenAI';
const dataDir = resolve(process.env.WATCHTOWER_DATA_DIR ?? resolve(process.env.INIT_CWD ?? process.cwd(), 'data/dev-agent-reach'));

await runDevTask({
  dataDir,
  sourceType: 'agent-reach:youtube',
  target,
  name: `YouTube ${target}`,
  adapter: new YoutubeAdapter(),
});
