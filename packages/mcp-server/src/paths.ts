import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const WORKSPACE_PACKAGE_NAME = 'watchtower-mcp-workspace';

export function resolveDefaultDataDir(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string {
  if (env.WATCHTOWER_DATA_DIR) return resolve(cwd, env.WATCHTOWER_DATA_DIR);
  return resolve(resolveWorkspaceRoot(cwd), 'data/mcp-server');
}

export function resolveWorkspaceRoot(startDir = process.cwd()): string {
  let current = resolve(startDir);

  while (true) {
    const packageJson = resolve(current, 'package.json');
    if (existsSync(packageJson)) {
      try {
        const manifest = JSON.parse(readFileSync(packageJson, 'utf8')) as { name?: string };
        if (manifest.name === WORKSPACE_PACKAGE_NAME) return current;
      } catch {
        // Keep walking up; falling back to startDir is safer than throwing at startup.
      }
    }

    const parent = dirname(current);
    if (parent === current) return resolve(startDir);
    current = parent;
  }
}
