import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

const isWindows = process.platform === 'win32';
const npmCmd = isWindows ? 'npm.cmd' : 'npm';
const npxCmd = isWindows ? 'npx.cmd' : 'npx';

console.log('🚀 正在启动 Watchtower 自动热重载开发模式...');
console.log('📦 1/2 正在执行初始编译...');

// 1. 初始编译
const initialBuild = spawn(npmCmd, ['run', 'build'], {
  stdio: 'inherit',
  shell: true,
});

initialBuild.on('close', (code) => {
  if (code !== 0) {
    console.error('❌ 初始编译失败，请检查 TypeScript 错误。');
    process.exit(code ?? 1);
  }

  console.log('✨ 初始编译完成，启动监听服务...');
  console.log('👀 TypeScript 增量监听 + Node.js 进程热重载已就绪\n');

  const env = { ...process.env, WATCHTOWER_DEV: '1' };

  // 2. 启动 tsc -b -w 增量监听
  const tscWatcher = spawn(npxCmd, [
    'tsc',
    '-b',
    '-w',
    '--preserveWatchOutput',
    'packages/core',
    'packages/notifications',
    'packages/adapters/agent-reach',
    'packages/mcp-server'
  ], {
    stdio: 'inherit',
    shell: true,
    env,
  });

  // 3. 启动 node --watch 服务
  const serverPath = resolve('packages/mcp-server/dist/src/service-server.js');
  const nodeWatcher = spawn('node', ['--watch', serverPath], {
    stdio: 'inherit',
    env,
  });

  const cleanup = () => {
    console.log('\n🛑 正在停止开发服务器...');
    try {
      tscWatcher.kill();
      nodeWatcher.kill();
    } catch {}
    process.exit(0);
  };

  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
});
