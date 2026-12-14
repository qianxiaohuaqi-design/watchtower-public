import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { backupData, restoreData } from '../src/backup.js';

test('backs up watchtower data into a timestamped copy with a manifest', async () => {
  const root = join(tmpdir(), `watchtower-backup-${Date.now()}`);
  const dataDir = join(root, 'mcp-server');
  const backupRoot = join(root, 'backups');
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(dataDir, 'tasks.json'), '{"tasks":[]}');

  try {
    const result = await backupData({
      dataDir,
      backupRoot,
      now: new Date('2026-08-26T12:34:56.789Z'),
    });
    assert.equal(result.copied, true);
    assert.match(result.backupDir, /mcp-server-2026-08-26T12-34-56-789Z$/);
    assert.equal(await readFile(join(result.backupDir, 'tasks.json'), 'utf8'), '{"tasks":[]}');
    const manifest = JSON.parse(await readFile(join(result.backupDir, 'backup-manifest.json'), 'utf8'));
    assert.equal(manifest.sourceDir, dataDir);
    assert.equal(manifest.copied, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('creates a manifest-only backup when data dir does not exist yet', async () => {
  const root = join(tmpdir(), `watchtower-backup-empty-${Date.now()}`);

  try {
    const result = await backupData({
      dataDir: join(root, 'missing-data'),
      backupRoot: join(root, 'backups'),
      now: new Date('2026-08-26T12:34:56.789Z'),
    });
    assert.equal(result.copied, false);
    const manifest = JSON.parse(await readFile(join(result.backupDir, 'backup-manifest.json'), 'utf8'));
    assert.equal(manifest.copied, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('restores watchtower data from a backup and preserves current data first', async () => {
  const root = join(tmpdir(), `watchtower-restore-${Date.now()}`);
  const dataDir = join(root, 'data');
  const backupRoot = join(root, 'backups');
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(dataDir, 'tasks.json'), '{"tasks":[{"id":"old"}]}');
  const backup = await backupData({
    dataDir,
    backupRoot,
    now: new Date('2026-08-26T12:34:56.789Z'),
  });
  await writeFile(join(dataDir, 'tasks.json'), '{"tasks":[{"id":"current"}]}');

  try {
    const result = await restoreData({
      dataDir,
      backupRoot,
      backupDir: backup.backupDir,
      confirmRestore: true,
      now: new Date('2026-08-27T00:00:00.000Z'),
    });

    assert.equal(result.restored, true);
    assert.match(result.preRestoreBackupDir ?? '', /data-pre-restore-2026-08-27T00-00-00-000Z$/);
    assert.equal(await readFile(join(dataDir, 'tasks.json'), 'utf8'), '{"tasks":[{"id":"old"}]}');
    assert.equal(await readFile(join(result.preRestoreBackupDir ?? '', 'tasks.json'), 'utf8'), '{"tasks":[{"id":"current"}]}');
    await assert.rejects(() => readFile(join(dataDir, 'backup-manifest.json'), 'utf8'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('restore requires confirmation and a restorable backup under backup root', async () => {
  const root = join(tmpdir(), `watchtower-restore-guard-${Date.now()}`);
  const dataDir = join(root, 'data');
  const backupRoot = join(root, 'backups');
  await mkdir(dataDir, { recursive: true });
  await writeFile(join(dataDir, 'tasks.json'), '{"tasks":[]}');
  const backup = await backupData({
    dataDir,
    backupRoot,
    now: new Date('2026-08-26T12:34:56.789Z'),
  });
  const emptyBackup = await backupData({
    dataDir: join(root, 'missing-data'),
    backupRoot,
    now: new Date('2026-08-26T12:35:56.789Z'),
  });

  try {
    await assert.rejects(
      () => restoreData({ dataDir, backupRoot, backupDir: backup.backupDir, confirmRestore: false }),
      /confirmRestore must be true/,
    );
    await assert.rejects(
      () => restoreData({ dataDir, backupRoot, backupDir: dataDir, confirmRestore: true }),
      /backupDir must be inside backupRoot/,
    );
    await assert.rejects(
      () => restoreData({ dataDir, backupRoot, backupDir: emptyBackup.backupDir, confirmRestore: true }),
      /manifest-only backup/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
