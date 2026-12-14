import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Store } from './types.js';

interface VersionRow {
  value: string;
  version: number;
}

export class SqliteJsonStore<T> implements Store<T> {
  private db?: DatabaseSync;
  private loadedVersion?: number;

  constructor(
    private readonly dbPath: string,
    private readonly key: string,
    private readonly defaultValue: T,
  ) {}

  async load(): Promise<T> {
    const db = await this.open();
    const row = db.prepare('SELECT value, version FROM documents WHERE key = ?').get(this.key) as VersionRow | undefined;
    if (!row) {
      this.loadedVersion = 0;
      return structuredClone(this.defaultValue);
    }
    this.loadedVersion = row.version;
    return JSON.parse(row.value) as T;
  }

  async save(value: T): Promise<void> {
    const db = await this.open();
    const payload = `${JSON.stringify(value, null, 2)}\n`;
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare('SELECT value, version FROM documents WHERE key = ?').get(this.key) as VersionRow | undefined;
      if (!row) {
        if (this.loadedVersion !== undefined && this.loadedVersion !== 0) {
          throw new Error(`SQLite store document "${this.key}" was removed after it was loaded`);
        }
        db.prepare('INSERT INTO documents (key, value, version, updated_at) VALUES (?, ?, 1, ?)').run(this.key, payload, new Date().toISOString());
        this.loadedVersion = 1;
      } else {
        if (this.loadedVersion !== undefined && row.version !== this.loadedVersion) {
          throw new Error(`SQLite store document "${this.key}" changed since it was loaded`);
        }
        const nextVersion = row.version + 1;
        db.prepare('UPDATE documents SET value = ?, version = ?, updated_at = ? WHERE key = ?').run(payload, nextVersion, new Date().toISOString(), this.key);
        this.loadedVersion = nextVersion;
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  close(): void {
    this.db?.close();
    this.db = undefined;
  }

  private async open(): Promise<DatabaseSync> {
    if (this.db) return this.db;
    await mkdir(dirname(this.dbPath), { recursive: true });
    const db = new DatabaseSync(this.dbPath);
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
    this.db = db;
    return db;
  }
}
