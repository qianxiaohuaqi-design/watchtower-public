import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { migrateJsonDataToSqlite } from '../src/migrate-sqlite.js';

test('migrates Watchtower JSON documents into SQLite without modifying JSON files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'watchtower-sqlite-migration-'));
  const dataDir = join(root, 'data');
  const sqlitePath = join(root, 'watchtower.sqlite');
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(dataDir, 'tasks.json'), '{"tasks":[{"id":"task-a"}]}');
  await writeFile(join(dataDir, 'ai-review-tasks.json'), '{"reviewTasks":[{"id":"review-a"}]}');
  await writeFile(join(dataDir, 'ai-model-configs.json'), '{"modelConfigs":[{"id":"model-a"}]}');
  await writeFile(join(dataDir, 'state.json'), '{"taskRuns":{"task-a":{"taskId":"task-a","baselineEstablished":true,"seenEventIds":[],"notifiedEventKeys":[],"outbox":[],"consecutiveFailures":0}}}');

  try {
    const result = await migrateJsonDataToSqlite({ dataDir, sqlitePath });
    const db = new DatabaseSync(sqlitePath);
    try {
      assert.equal(result.documents.length, 4);
      assert.equal(result.documents.every((document) => document.fromJson), true);
      assert.deepEqual(readDocument(db, 'tasks'), { tasks: [{ id: 'task-a' }] });
      assert.deepEqual(readDocument(db, 'ai-review-tasks'), { reviewTasks: [{ id: 'review-a' }] });
      assert.deepEqual(readDocument(db, 'ai-model-configs'), { modelConfigs: [{ id: 'model-a' }] });
      assert.equal(readDocument(db, 'state').taskRuns['task-a'].baselineEstablished, true);
    } finally {
      db.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('migration fills missing JSON files with defaults', async () => {
  const root = await mkdtemp(join(tmpdir(), 'watchtower-sqlite-migration-defaults-'));
  const dataDir = join(root, 'data');
  const sqlitePath = join(root, 'watchtower.sqlite');
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(dataDir, 'tasks.json'), '{"tasks":[{"id":"task-a"}]}');

  try {
    const result = await migrateJsonDataToSqlite({ dataDir, sqlitePath });
    const db = new DatabaseSync(sqlitePath);
    try {
      assert.equal(result.documents.filter((document) => document.fromJson).length, 1);
      assert.deepEqual(readDocument(db, 'tasks'), { tasks: [{ id: 'task-a' }] });
      assert.deepEqual(readDocument(db, 'ai-review-tasks'), { reviewTasks: [] });
      assert.deepEqual(readDocument(db, 'ai-model-configs'), { modelConfigs: [] });
      assert.deepEqual(readDocument(db, 'state'), { taskRuns: {} });
    } finally {
      db.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('migration refuses to overwrite existing SQLite documents unless requested', async () => {
  const root = await mkdtemp(join(tmpdir(), 'watchtower-sqlite-migration-overwrite-'));
  const dataDir = join(root, 'data');
  const sqlitePath = join(root, 'watchtower.sqlite');
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(dataDir, 'tasks.json'), '{"tasks":[{"id":"json-task"}]}');

  try {
    await migrateJsonDataToSqlite({ dataDir, sqlitePath });
    await writeFile(join(dataDir, 'tasks.json'), '{"tasks":[{"id":"replacement-task"}]}');
    await assert.rejects(
      () => migrateJsonDataToSqlite({ dataDir, sqlitePath }),
      /already exists/,
    );

    const result = await migrateJsonDataToSqlite({ dataDir, sqlitePath, overwrite: true });
    const db = new DatabaseSync(sqlitePath);
    try {
      assert.equal(result.overwritten, true);
      assert.deepEqual(readDocument(db, 'tasks'), { tasks: [{ id: 'replacement-task' }] });
    } finally {
      db.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function readDocument(db: DatabaseSync, key: string): any {
  const row = db.prepare('SELECT value FROM documents WHERE key = ?').get(key) as { value: string };
  return JSON.parse(row.value);
}
