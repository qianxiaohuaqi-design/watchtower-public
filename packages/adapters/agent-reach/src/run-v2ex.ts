import { resolve } from 'node:path';
import { V2exAdapter } from './v2ex.js';
import { runDevTask } from './dev-runner.js';

const target = process.argv[2] ?? 'hot';
const dataDir = resolve(process.env.WATCHTOWER_DATA_DIR ?? resolve(process.env.INIT_CWD ?? process.cwd(), 'data/dev-agent-reach'));

await runDevTask({
  dataDir,
  sourceType: 'agent-reach:v2ex',
  target,
  name: `V2EX：${target}`,
  adapter: new V2exAdapter(),
});
