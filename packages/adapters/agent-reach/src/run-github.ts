import { resolve } from 'node:path';
import { GithubAdapter } from './github.js';
import { runDevTask } from './dev-runner.js';

const target = process.argv.slice(2).join(' ').trim() || 'releases:openai/openai-node';
const dataDir = resolve(process.env.WATCHTOWER_DATA_DIR ?? resolve(process.env.INIT_CWD ?? process.cwd(), 'data/dev-agent-reach'));

await runDevTask({
  dataDir,
  sourceType: 'agent-reach:github',
  target,
  name: `GitHub ${target}`,
  adapter: new GithubAdapter(),
});
