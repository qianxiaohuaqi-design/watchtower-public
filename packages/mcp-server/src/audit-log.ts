import { mkdir, appendFile, open, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export interface AuditLogOptions {
  dataDir: string;
  now?: () => Date;
}

export interface AuditEntry {
  id?: string;
  action: string;
  ok: boolean;
  targetType?: string;
  targetId?: string;
  detail?: Record<string, string | number | boolean | undefined>;
  snapshot?: Record<string, any>;
  at?: string;
}

const AUDIT_TAIL_BYTES = 1024 * 1024;

export class AuditLog {
  private readonly filePath: string;
  private readonly now: () => Date;

  constructor(options: AuditLogOptions) {
    this.filePath = resolve(options.dataDir, 'audit.log.jsonl');
    this.now = options.now ?? (() => new Date());
  }

  async record(entry: AuditEntry): Promise<AuditEntry> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const at = entry.at ?? this.now().toISOString();
    const id = entry.id ?? `audit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const safeEntry: AuditEntry = {
      id,
      at,
      action: sanitizeText(entry.action, 120),
      ok: entry.ok,
      targetType: entry.targetType ? sanitizeText(entry.targetType, 80) : undefined,
      targetId: entry.targetId ? sanitizeText(entry.targetId, 160) : undefined,
      detail: sanitizeDetail(entry.detail),
      snapshot: entry.snapshot ? entry.snapshot : undefined,
    };
    await appendFile(this.filePath, `${JSON.stringify(safeEntry)}\n`, 'utf8');
    return safeEntry;
  }

  async list(limit = 50): Promise<AuditEntry[]> {
    const max = Math.max(1, Math.min(200, Math.floor(limit)));
    const raw = await readAuditTail(this.filePath, AUDIT_TAIL_BYTES);
    if (!raw) return [];
    const entries = raw
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => parseAuditLine(line))
      .filter((entry): entry is AuditEntry => Boolean(entry));
    return entries.slice(-max).reverse();
  }

  async getById(id: string): Promise<AuditEntry | undefined> {
    const list = await this.list(200);
    return list.find((e) => e.id === id);
  }
}

async function readAuditTail(filePath: string, maxBytes: number): Promise<string> {
  try {
    const fileStat = await stat(filePath);
    const start = Math.max(0, fileStat.size - maxBytes);
    const length = fileStat.size - start;
    const handle = await open(filePath, 'r');
    try {
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, start);
      const text = buffer.toString('utf8');
      const firstLineBreak = text.search(/\r?\n/);
      return start > 0 && firstLineBreak >= 0 ? text.slice(firstLineBreak + 1) : text;
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (isFileNotFound(error)) return '';
    throw error;
  }
}

function isFileNotFound(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && (error as { code?: unknown }).code === 'ENOENT';
}

function parseAuditLine(line: string): AuditEntry | undefined {
  try {
    const parsed = JSON.parse(line) as AuditEntry;
    if (!parsed || typeof parsed.action !== 'string' || typeof parsed.ok !== 'boolean') return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function sanitizeDetail(detail?: Record<string, string | number | boolean | undefined>): Record<string, string | number | boolean> | undefined {
  if (!detail) return undefined;
  const result: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(detail)) {
    if (value === undefined) continue;
    if (typeof value === 'string') result[sanitizeText(key, 80)] = sanitizeText(value, 200);
    else result[sanitizeText(key, 80)] = value;
  }
  return result;
}

function sanitizeText(value: string, maxLength: number): string {
  return value.replace(/[\r\n\t]+/g, ' ').slice(0, maxLength);
}
