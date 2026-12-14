import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { resolveDefaultDataDir, resolveWorkspaceRoot } from './paths.js';

export interface BackupOptions {
  dataDir?: string;
  backupRoot?: string;
  now?: Date;
}

export interface BackupResult {
  sourceDir: string;
  backupDir: string;
  createdAt: string;
  copied: boolean;
}

export interface RestoreOptions extends BackupOptions {
  backupDir: string;
  confirmRestore: boolean;
}

export interface RestoreResult {
  dataDir: string;
  backupDir: string;
  restoredAt: string;
  preRestoreBackupDir?: string;
  restored: boolean;
}

export async function backupData(options: BackupOptions = {}): Promise<BackupResult> {
  const sourceDir = resolve(options.dataDir ?? resolveDefaultDataDir());
  const createdAt = (options.now ?? new Date()).toISOString();
  const backupRoot = resolve(options.backupRoot ?? join(resolveWorkspaceRoot(), 'data/backups'));
  const backupDir = join(backupRoot, `${basename(sourceDir)}-${safeTimestamp(createdAt)}`);

  if (!existsSync(sourceDir)) {
    await mkdir(backupDir, { recursive: true });
    await writeManifest(backupDir, { sourceDir, backupDir, createdAt, copied: false });
    return { sourceDir, backupDir, createdAt, copied: false };
  }

  await mkdir(backupRoot, { recursive: true });
  await cp(sourceDir, backupDir, { recursive: true, errorOnExist: true, force: false });
  await writeManifest(backupDir, { sourceDir, backupDir, createdAt, copied: true });
  return { sourceDir, backupDir, createdAt, copied: true };
}

export async function restoreData(options: RestoreOptions): Promise<RestoreResult> {
  if (options.confirmRestore !== true) throw new Error('confirmRestore must be true');

  const dataDir = resolve(options.dataDir ?? resolveDefaultDataDir());
  const restoredAt = (options.now ?? new Date()).toISOString();
  const backupRoot = resolve(options.backupRoot ?? join(resolveWorkspaceRoot(), 'data/backups'));
  const backupDir = resolve(options.backupDir);
  assertInside(backupDir, backupRoot, 'backupDir must be inside backupRoot');
  if (!existsSync(backupDir)) throw new Error('backupDir does not exist');

  const manifest = await readBackupManifest(backupDir);
  if (manifest && manifest.copied !== true) throw new Error('backupDir is a manifest-only backup and cannot be restored');

  const parentDir = dirname(dataDir);
  const stamp = safeTimestamp(restoredAt);
  const restoreTempDir = join(parentDir, `.${basename(dataDir)}-restore-${stamp}.tmp`);
  await rm(restoreTempDir, { recursive: true, force: true });
  await mkdir(parentDir, { recursive: true });
  await cp(backupDir, restoreTempDir, {
    recursive: true,
    errorOnExist: true,
    force: false,
    filter: (source) => source !== join(backupDir, 'backup-manifest.json'),
  });

  let preRestoreBackupDir: string | undefined;
  if (existsSync(dataDir)) {
    await mkdir(backupRoot, { recursive: true });
    preRestoreBackupDir = join(backupRoot, `${basename(dataDir)}-pre-restore-${stamp}`);
    await rename(dataDir, preRestoreBackupDir);
  }

  await rename(restoreTempDir, dataDir);
  return { dataDir, backupDir, restoredAt, ...(preRestoreBackupDir ? { preRestoreBackupDir } : {}), restored: true };
}

function safeTimestamp(value: string): string {
  return value.replace(/[:.]/g, '-');
}

async function writeManifest(backupDir: string, result: BackupResult): Promise<void> {
  await writeFile(join(backupDir, 'backup-manifest.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
}

async function readBackupManifest(backupDir: string): Promise<BackupResult | undefined> {
  const manifestPath = join(backupDir, 'backup-manifest.json');
  if (!existsSync(manifestPath)) return undefined;
  return JSON.parse(await readFile(manifestPath, 'utf8')) as BackupResult;
}

function assertInside(child: string, parent: string, message: string): void {
  const rel = relative(parent, child);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error(message);
}
