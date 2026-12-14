import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createWatchtowerHttpServer } from '../src/http-server.js';
import { WatchtowerController } from '../src/controller.js';

async function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Failed to bind server address');
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

test('serves full knowledge notes REST API suite', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'watchtower-notes-api-test-'));
  const controller = new WatchtowerController({ dataDir });
  const server = createWatchtowerHttpServer({ dataDir, controller });

  try {
    const baseUrl = await listen(server);

    // 1. Initial list empty
    const initial = await fetch(`${baseUrl}/api/notes`).then((r) => r.json()) as any;
    assert.deepEqual(initial.notes, []);

    // 2. Create note
    const createRes = await fetch(`${baseUrl}/api/notes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sourceUrl: 'https://www.bilibili.com/video/BV1test',
        title: '测试视频',
        author: '测试UP',
        tags: ['学习', '前端'],
      }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json() as any;
    assert.ok(created.note.id);
    assert.equal(created.note.sourceType, 'bilibili');
    const noteId = created.note.id;

    // 3. Get note detail
    const getRes = await fetch(`${baseUrl}/api/notes/${noteId}`);
    assert.equal(getRes.status, 200);
    const detail = await getRes.json() as any;
    assert.equal(detail.note.title, '测试视频');
    assert.equal(detail.anchors.length, 0);

    // 4. Update note
    const updateRes = await fetch(`${baseUrl}/api/notes/${noteId}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: '测试视频（更新标题）',
        tags: ['学习', '前端', 'Vue3'],
      }),
    });
    assert.equal(updateRes.status, 200);
    const updated = await updateRes.json() as any;
    assert.equal(updated.note.title, '测试视频（更新标题）');
    assert.deepEqual(updated.note.tags, ['学习', '前端', 'Vue3']);

    // 5. Add timestamp anchor
    const addAnchorRes = await fetch(`${baseUrl}/api/notes/${noteId}/anchors`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'timestamp',
        timeSeconds: 95,
        contentMarkdown: '01:35 讲到核心原理解析',
        sortOrder: 1,
      }),
    });
    assert.equal(addAnchorRes.status, 201);
    const anchorBody = await addAnchorRes.json() as any;
    const anchorId = anchorBody.anchor.id;
    assert.equal(anchorBody.anchor.timeSeconds, 95);

    // 6. Update anchor
    const updateAnchorRes = await fetch(`${baseUrl}/api/notes/${noteId}/anchors/${anchorId}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contentMarkdown: '01:35 修改后笔记：讲到核心原理解析与防抖',
      }),
    });
    assert.equal(updateAnchorRes.status, 200);
    const updatedAnchor = await updateAnchorRes.json() as any;
    assert.equal(updatedAnchor.anchor.contentMarkdown, '01:35 修改后笔记：讲到核心原理解析与防抖');

    // 7. AI assist summary
    const aiRes = await fetch(`${baseUrl}/api/notes/${noteId}/ai-assist`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: '提取核心章节要点' }),
    });
    assert.equal(aiRes.status, 200);
    const aiBody = await aiRes.json() as any;
    assert.ok(aiBody.note.aiSummary);
    assert.ok(aiBody.note.aiSummary.keyTakeaways.length > 0);

    // 8. Export Markdown
    const exportRes = await fetch(`${baseUrl}/api/notes/${noteId}/export.md`);
    assert.equal(exportRes.status, 200);
    assert.match(exportRes.headers.get('content-type') || '', /text\/markdown/);
    const markdown = await exportRes.text();
    assert.ok(markdown.includes('# 测试视频（更新标题）'));
    assert.ok(markdown.includes('`[01:35]`'));
    assert.ok(markdown.includes('01:35 修改后笔记：讲到核心原理解析与防抖'));

    // 9. Delete anchor
    const delAnchorRes = await fetch(`${baseUrl}/api/notes/${noteId}/anchors/${anchorId}`, {
      method: 'DELETE',
    });
    assert.equal(delAnchorRes.status, 200);
    const delAnchorBody = await delAnchorRes.json() as any;
    assert.equal(delAnchorBody.ok, true);

    // 10. Delete note
    const delNoteRes = await fetch(`${baseUrl}/api/notes/${noteId}`, {
      method: 'DELETE',
    });
    assert.equal(delNoteRes.status, 200);
    const delNoteBody = await delNoteRes.json() as any;
    assert.equal(delNoteBody.ok, true);

    // Verify 404 after deletion
    const verifyRes = await fetch(`${baseUrl}/api/notes/${noteId}`);
    assert.equal(verifyRes.status, 404);
  } finally {
    controller.close();
    server.close();
    await rm(dataDir, { recursive: true, force: true }).catch(() => {});
  }
});
