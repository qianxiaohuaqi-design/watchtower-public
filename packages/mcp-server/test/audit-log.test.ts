import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AuditLog } from '../src/audit-log.js';

test('audit log listing reads recent tail entries without requiring the whole file', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-audit-tail-'));
  try {
    const filePath = join(dataDir, 'audit.log.jsonl');
    await appendFile(filePath, `${'x'.repeat(1024 * 1024)}\n`, 'utf8');
    for (let index = 0; index < 3; index += 1) {
      await appendFile(filePath, `${JSON.stringify({
        id: `audit-${index}`,
        at: `2026-08-21T00:00:0${index}.000Z`,
        action: `task.${index}`,
        ok: true,
      })}\n`, 'utf8');
    }

    const log = new AuditLog({ dataDir });
    const entries = await log.list(2);

    assert.deepEqual(entries.map((entry) => entry.id), ['audit-2', 'audit-1']);
    assert.deepEqual(entries.map((entry) => entry.action), ['task.2', 'task.1']);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
