import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { resolveDefaultDataDir } from '../src/paths.js';

test('resolves default data dir from the workspace root when launched in a package', async () => {
  const root = join(tmpdir(), `watchtower-paths-${Date.now()}`);
  const packageDir = join(root, 'packages/mcp-server');
  await mkdir(packageDir, { recursive: true });
  await writeFile(join(root, 'package.json'), '{"name":"watchtower-mcp-workspace"}');

  assert.equal(resolveDefaultDataDir({}, packageDir), join(root, 'data/mcp-server'));
});

test('WATCHTOWER_DATA_DIR overrides workspace discovery', () => {
  assert.equal(resolveDefaultDataDir({ WATCHTOWER_DATA_DIR: 'custom-data' }, 'C:/example'), 'C:\\example\\custom-data');
});
