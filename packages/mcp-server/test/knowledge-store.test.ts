import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  KnowledgeStore,
  formatTimeSeconds,
  inferSourceType,
} from '../src/knowledge/index.js';

test('inferSourceType correctly identifies media platforms', () => {
  assert.equal(inferSourceType('https://www.bilibili.com/video/BV1xx411c7mD'), 'bilibili');
  assert.equal(inferSourceType('https://b23.tv/BV1xx411c7mD'), 'bilibili');
  assert.equal(inferSourceType('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'youtube');
  assert.equal(inferSourceType('https://youtu.be/dQw4w9WgXcQ'), 'youtube');
  assert.equal(inferSourceType('https://blog.example.com/feed.xml'), 'rss');
  assert.equal(inferSourceType('https://news.ycombinator.com/item?id=123'), 'article');
  assert.equal(inferSourceType('https://any.com', 'custom_type'), 'custom_type');
});

test('formatTimeSeconds handles various timestamps', () => {
  assert.equal(formatTimeSeconds(0), '00:00');
  assert.equal(formatTimeSeconds(65), '01:05');
  assert.equal(formatTimeSeconds(258), '04:18');
  assert.equal(formatTimeSeconds(3665), '01:01:05');
  assert.equal(formatTimeSeconds(null), '00:00');
});

test('KnowledgeStore manages notes, anchors, and markdown export in SQLite', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'watchtower-knowledge-test-'));
  const dbPath = join(dir, 'knowledge.sqlite');
  const store = new KnowledgeStore(dbPath);

  try {
    // 1. Create notes
    const note1 = store.createNote({
      sourceUrl: 'https://www.bilibili.com/video/BV123456',
      title: '从零构建分布式监控系统',
      author: '技术UP主',
      summary: '讲解了调度器与去重机制',
      tags: ['架构', 'Node.js', '系统设计'],
    });

    assert.ok(note1.id);
    assert.equal(note1.sourceType, 'bilibili');
    assert.equal(note1.tags.length, 3);

    const note2 = store.createNote({
      sourceUrl: 'https://www.youtube.com/watch?v=abc',
      title: 'Advanced Agentic Coding Workflows',
      author: 'Anthropic Researcher',
      tags: ['AI', 'Agent'],
    });
    assert.equal(note2.sourceType, 'youtube');

    // 2. List & Filter notes
    const allNotes = store.listNotes();
    assert.equal(allNotes.length, 2);

    const bilibiliNotes = store.listNotes({ sourceType: 'bilibili' });
    assert.equal(bilibiliNotes.length, 1);
    assert.equal(bilibiliNotes[0].id, note1.id);

    const tagNotes = store.listNotes({ tag: '架构' });
    assert.equal(tagNotes.length, 1);

    const searchNotes = store.listNotes({ search: 'Agentic' });
    assert.equal(searchNotes.length, 1);
    assert.equal(searchNotes[0].id, note2.id);

    // 3. Update note
    const updatedNote = store.updateNote(note1.id, {
      title: '从零构建分布式监控系统（精讲版）',
      tags: ['架构', 'Node.js', '并发'],
    });
    assert.ok(updatedNote);
    assert.equal(updatedNote.title, '从零构建分布式监控系统（精讲版）');
    assert.deepEqual(updatedNote.tags, ['架构', 'Node.js', '并发']);

    // 4. Add anchors
    const anchor1 = store.addAnchor(note1.id, {
      type: 'timestamp',
      timeSeconds: 154, // 02:34
      contentMarkdown: '这里详细介绍了环形队列与滑动窗口去重。',
      sortOrder: 1,
    });
    assert.ok(anchor1.id);
    assert.equal(anchor1.timeSeconds, 154);

    const anchor2 = store.addAnchor(note1.id, {
      type: 'timestamp',
      timeSeconds: 312, // 05:12
      quoteText: '核心公式：Jitter = (Hash % 1000) * interval',
      contentMarkdown: '利用调度抖动（Jitter）避免雪崩击穿。',
      sortOrder: 2,
    });

    const anchor3 = store.addAnchor(note1.id, {
      type: 'highlight',
      quoteText: '高可用不仅是冗余，更是优雅降级。',
      contentMarkdown: '金句摘录，适合作为总结。',
      sortOrder: 3,
    });

    // 5. Query note with anchors
    const detail = store.getNote(note1.id);
    assert.ok(detail);
    assert.equal(detail.note.title, '从零构建分布式监控系统（精讲版）');
    assert.equal(detail.anchors.length, 3);
    assert.equal(detail.anchors[0].id, anchor1.id);
    assert.equal(detail.anchors[1].id, anchor2.id);

    // 6. Update anchor
    const updatedAnchor = store.updateAnchor(anchor1.id, {
      contentMarkdown: '修改后：环形队列内存优化方案。',
    });
    assert.ok(updatedAnchor);
    assert.equal(updatedAnchor.contentMarkdown, '修改后：环形队列内存优化方案。');

    // 7. Attach AI summary
    store.updateNote(note1.id, {
      aiSummary: {
        outline: [
          { timeSeconds: 60, title: '背景与痛点', summary: '为什么需要分布式监控' },
          { timeSeconds: 154, title: '核心去重算法', summary: '滑动窗口与指纹比对' },
        ],
        keyTakeaways: [
          '解耦通知与调度逻辑',
          '通过 WAL 模式保障单机百万写入安全',
        ],
        generatedAt: new Date().toISOString(),
        modelUsed: 'mock-deepseek',
      },
    });

    // 8. Markdown export
    const markdown = store.exportMarkdown(note1.id);
    assert.ok(markdown.includes('# 从零构建分布式监控系统（精讲版）'));
    assert.ok(markdown.includes('https://www.bilibili.com/video/BV123456'));
    assert.ok(markdown.includes('## 🤖 AI 智能提炼'));
    assert.ok(markdown.includes('核心去重算法'));
    assert.ok(markdown.includes('`[02:34]`'));
    assert.ok(markdown.includes('环形队列内存优化方案'));
    assert.ok(markdown.includes('核心公式：Jitter'));

    // 9. Delete anchor
    const deletedAnchor = store.deleteAnchor(anchor3.id);
    assert.equal(deletedAnchor, true);
    assert.equal(store.listAnchors(note1.id).length, 2);

    // 10. Cascading delete note
    const deletedNote = store.deleteNote(note1.id);
    assert.equal(deletedNote, true);
    assert.equal(store.getNote(note1.id), null);
    // Anchors should be deleted by cascade
    assert.equal(store.listAnchors(note1.id).length, 0);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});
