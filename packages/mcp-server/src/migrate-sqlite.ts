import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  EMPTY_MONITOR_STATE,
  type AiModelConfigFile,
  type AiReviewTaskFile,
  type MonitorState,
  type TaskFile,
} from '@watchtower-mcp/core';
import { resolveDefaultDataDir } from './paths.js';

export interface SqliteMigrationOptions {
  dataDir?: string;
  sqlitePath?: string;
  overwrite?: boolean;
}

export interface SqliteMigrationResult {
  dataDir: string;
  sqlitePath: string;
  overwritten: boolean;
  documents: Array<{ key: string; sourcePath: string; fromJson: boolean; bytes: number }>;
}

interface MigrationDocument<T> {
  key: string;
  fileName: string;
  defaultValue: T;
}

const MIGRATION_DOCUMENTS: Array<MigrationDocument<unknown>> = [
  { key: 'tasks', fileName: 'tasks.json', defaultValue: { tasks: [] } satisfies TaskFile },
  { key: 'ai-review-tasks', fileName: 'ai-review-tasks.json', defaultValue: { reviewTasks: [] } satisfies AiReviewTaskFile },
  { key: 'ai-model-configs', fileName: 'ai-model-configs.json', defaultValue: { modelConfigs: [] } satisfies AiModelConfigFile },
  { key: 'state', fileName: 'state.json', defaultValue: EMPTY_MONITOR_STATE satisfies MonitorState },
];

export async function migrateJsonDataToSqlite(options: SqliteMigrationOptions = {}): Promise<SqliteMigrationResult> {
  const dataDir = resolve(options.dataDir ?? resolveDefaultDataDir());
  const sqlitePath = resolve(options.sqlitePath ?? resolve(dataDir, 'watchtower.sqlite'));
  const documents = await Promise.all(MIGRATION_DOCUMENTS.map((document) => readMigrationDocument(dataDir, document)));

  await mkdir(dirname(sqlitePath), { recursive: true });
  const db = new DatabaseSync(sqlitePath);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec([
      'CREATE TABLE IF NOT EXISTS documents (',
      '  key TEXT PRIMARY KEY,',
      '  value TEXT NOT NULL,',
      '  version INTEGER NOT NULL DEFAULT 1,',
      '  updated_at TEXT NOT NULL',
      ')',
    ].join('\n'));

    if (!options.overwrite) {
      const existing = db.prepare('SELECT key FROM documents WHERE key IN (?, ?, ?, ?) LIMIT 1')
        .get(...MIGRATION_DOCUMENTS.map((document) => document.key)) as { key: string } | undefined;
      if (existing) throw new Error(`SQLite document "${existing.key}" already exists; pass overwrite=true to replace migrated documents`);
    }

    const migratedAt = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const document of documents) {
        db.prepare([
          'INSERT INTO documents (key, value, version, updated_at) VALUES (?, ?, 1, ?)',
          'ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = documents.version + 1, updated_at = excluded.updated_at',
        ].join(' '))
          .run(document.key, document.payload, migratedAt);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.close();
  }

  return {
    dataDir,
    sqlitePath,
    overwritten: options.overwrite === true,
    documents: documents.map(({ payload, ...document }) => ({ ...document, bytes: Buffer.byteLength(payload, 'utf8') })),
  };
}

async function readMigrationDocument<T>(dataDir: string, document: MigrationDocument<T>): Promise<{
  key: string;
  sourcePath: string;
  fromJson: boolean;
  payload: string;
}> {
  const sourcePath = resolve(dataDir, document.fileName);
  if (!existsSync(sourcePath)) {
    return {
      key: document.key,
      sourcePath,
      fromJson: false,
      payload: `${JSON.stringify(document.defaultValue, null, 2)}\n`,
    };
  }
  const raw = await readFile(sourcePath, 'utf8');
  const parsed = JSON.parse(raw) as unknown;
  return {
    key: document.key,
    sourcePath,
    fromJson: true,
    payload: `${JSON.stringify(parsed, null, 2)}\n`,
  };
}

function parseArgs(argv: string[]): SqliteMigrationOptions {
  const options: SqliteMigrationOptions = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--data-dir') options.dataDir = requiredArg(argv, ++index, arg);
    else if (arg === '--sqlite-path') options.sqlitePath = requiredArg(argv, ++index, arg);
    else if (arg === '--overwrite') options.overwrite = true;
    else if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

function requiredArg(argv: string[], index: number, name: string): string {
  const value = argv[index];
  if (!value) throw new Error(`${name} requires a value`);
  return value;
}

function printHelp(): void {
  console.log([
    'Usage: node dist/src/migrate-sqlite.js [--data-dir <dir>] [--sqlite-path <file>] [--overwrite]',
    '',
    'Migrates Watchtower JSON documents into the SQLite document store.',
    'JSON files are not modified or deleted. Existing SQLite documents are not overwritten unless --overwrite is passed.',
  ].join('\n'));
}

if (process.argv[1]?.endsWith('migrate-sqlite.js')) {
  migrateJsonDataToSqlite(parseArgs(process.argv.slice(2)))
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
