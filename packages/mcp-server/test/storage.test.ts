import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWatchtowerStores } from '../src/storage.js';

test('storage factory defaults to JSON stores', () => {
  const stores = createWatchtowerStores({ dataDir: 'unused', env: {} });

  assert.equal(stores.backend, 'json');
  assert.equal(stores.sqlitePath, undefined);
});

test('storage factory can select SQLite stores from environment', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'watchtower-storage-factory-'));
  try {
    const sqlitePath = join(directory, 'custom.sqlite');
    const stores = createWatchtowerStores({
      dataDir: directory,
      env: {
        WATCHTOWER_STORE_BACKEND: 'sqlite',
        WATCHTOWER_SQLITE_PATH: sqlitePath,
      },
    });

    assert.equal(stores.backend, 'sqlite');
    assert.equal(stores.sqlitePath, sqlitePath);
    await stores.taskStore.save({ tasks: [] });
    assert.deepEqual(await stores.taskStore.load(), { tasks: [] });
    stores.taskStore.close?.();
    stores.aiReviewTaskStore.close?.();
    stores.aiModelConfigStore.close?.();
    stores.stateStore.close?.();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('storage factory rejects unknown backends', () => {
  assert.throws(
    () => createWatchtowerStores({ dataDir: 'unused', env: { WATCHTOWER_STORE_BACKEND: 'xml' } }),
    /WATCHTOWER_STORE_BACKEND/,
  );
});
