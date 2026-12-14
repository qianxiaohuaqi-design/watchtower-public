import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SqliteJsonStore } from '../src/sqlite-store.js';

interface ExampleDocument {
  items: string[];
}

test('SQLite JSON store persists documents by key', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'watchtower-sqlite-store-'));
  try {
    const dbPath = join(directory, 'watchtower.sqlite');
    const store = new SqliteJsonStore<ExampleDocument>(dbPath, 'example', { items: [] });

    assert.deepEqual(await store.load(), { items: [] });
    await store.save({ items: ['one'] });

    const reloaded = new SqliteJsonStore<ExampleDocument>(dbPath, 'example', { items: [] });
    assert.deepEqual(await reloaded.load(), { items: ['one'] });
    store.close();
    reloaded.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('SQLite JSON store rejects stale cross-process style saves', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'watchtower-sqlite-store-'));
  try {
    const dbPath = join(directory, 'watchtower.sqlite');
    const first = new SqliteJsonStore<ExampleDocument>(dbPath, 'example', { items: [] });
    const second = new SqliteJsonStore<ExampleDocument>(dbPath, 'example', { items: [] });

    assert.deepEqual(await first.load(), { items: [] });
    assert.deepEqual(await second.load(), { items: [] });

    await first.save({ items: ['first'] });

    await assert.rejects(
      () => second.save({ items: ['second'] }),
      /changed since it was loaded/,
    );

    const reloaded = new SqliteJsonStore<ExampleDocument>(dbPath, 'example', { items: [] });
    assert.deepEqual(await reloaded.load(), { items: ['first'] });
    first.close();
    second.close();
    reloaded.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
