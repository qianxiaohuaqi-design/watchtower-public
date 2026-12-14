import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type {
  CreateAnchorInput,
  CreateNoteInput,
  MediaNote,
  NoteAnchor,
  NoteFilter,
  NoteWithAnchors,
  UpdateAnchorInput,
  UpdateNoteInput,
} from './types.js';

interface NoteRow {
  id: string;
  source_url: string;
  source_type: string;
  title: string;
  author: string | null;
  cover_url: string | null;
  summary: string | null;
  tags_json: string;
  ai_summary_json: string | null;
  created_at: string;
  updated_at: string;
}

interface AnchorRow {
  id: string;
  note_id: string;
  type: string;
  time_seconds: number | null;
  quote_text: string | null;
  content_markdown: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export function inferSourceType(url: string, explicitType?: string): string {
  if (explicitType && explicitType.trim()) return explicitType.trim().toLowerCase();
  const lower = (url || '').toLowerCase();
  if (lower.includes('bilibili.com') || lower.includes('b23.tv')) return 'bilibili';
  if (lower.includes('youtube.com') || lower.includes('youtu.be')) return 'youtube';
  if (lower.endsWith('.xml') || lower.includes('/rss') || lower.includes('/feed')) return 'rss';
  return 'article';
}

export function formatTimeSeconds(seconds?: number | null): string {
  if (seconds === undefined || seconds === null || isNaN(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export class KnowledgeStore {
  private db: DatabaseSync;

  constructor(private readonly dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.init();
  }

  private init(): void {
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec('PRAGMA foreign_keys = ON');

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS notes (
        id TEXT PRIMARY KEY,
        source_url TEXT NOT NULL,
        source_type TEXT NOT NULL,
        title TEXT NOT NULL,
        author TEXT,
        cover_url TEXT,
        summary TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        ai_summary_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS note_anchors (
        id TEXT PRIMARY KEY,
        note_id TEXT NOT NULL,
        type TEXT NOT NULL,
        time_seconds REAL,
        quote_text TEXT,
        content_markdown TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_notes_created_at ON notes(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_notes_source_type ON notes(source_type);
      CREATE INDEX IF NOT EXISTS idx_note_anchors_note_id ON note_anchors(note_id, sort_order ASC, time_seconds ASC);
    `);
  }

  private rowToNote(row: NoteRow): MediaNote {
    let tags: string[] = [];
    try {
      tags = JSON.parse(row.tags_json);
    } catch {}

    let aiSummary = undefined;
    if (row.ai_summary_json) {
      try {
        aiSummary = JSON.parse(row.ai_summary_json);
      } catch {}
    }

    return {
      id: row.id,
      sourceUrl: row.source_url,
      sourceType: row.source_type,
      title: row.title,
      author: row.author || undefined,
      coverUrl: row.cover_url || undefined,
      summary: row.summary || undefined,
      tags,
      aiSummary,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listNotes(filter: NoteFilter = {}): MediaNote[] {
    let sql = 'SELECT * FROM notes WHERE 1=1';
    const params: (string | number)[] = [];

    if (filter.sourceType && filter.sourceType.trim()) {
      sql += ' AND source_type = ?';
      params.push(filter.sourceType.trim().toLowerCase());
    }

    if (filter.search && filter.search.trim()) {
      sql += ' AND (title LIKE ? OR author LIKE ? OR summary LIKE ?)';
      const term = `%${filter.search.trim()}%`;
      params.push(term, term, term);
    }

    if (filter.tag && filter.tag.trim()) {
      sql += ' AND tags_json LIKE ?';
      params.push(`%"${filter.tag.trim()}"%`);
    }

    sql += ' ORDER BY updated_at DESC, created_at DESC';

    if (filter.limit !== undefined && filter.limit > 0) {
      sql += ' LIMIT ?';
      params.push(filter.limit);
      if (filter.offset !== undefined && filter.offset > 0) {
        sql += ' OFFSET ?';
        params.push(filter.offset);
      }
    }

    const rows = this.db.prepare(sql).all(...params) as unknown as NoteRow[];
    return rows.map((row) => this.rowToNote(row));
  }

  getNote(id: string): NoteWithAnchors | null {
    const row = this.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as unknown as NoteRow | undefined;
    if (!row) return null;
    const note = this.rowToNote(row);
    const anchors = this.listAnchors(id);
    return { note, anchors };
  }

  createNote(input: CreateNoteInput): MediaNote {
    const now = new Date().toISOString();
    const id = input.id?.trim() || randomUUID();
    const sourceType = inferSourceType(input.sourceUrl, input.sourceType);
    const tagsJson = JSON.stringify(Array.isArray(input.tags) ? input.tags : []);
    const aiSummaryJson = input.aiSummary ? JSON.stringify(input.aiSummary) : null;

    this.db
      .prepare(`
        INSERT INTO notes (id, source_url, source_type, title, author, cover_url, summary, tags_json, ai_summary_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        input.sourceUrl,
        sourceType,
        input.title,
        input.author || null,
        input.coverUrl || null,
        input.summary || null,
        tagsJson,
        aiSummaryJson,
        now,
        now,
      );

    return {
      id,
      sourceUrl: input.sourceUrl,
      sourceType,
      title: input.title,
      author: input.author,
      coverUrl: input.coverUrl,
      summary: input.summary,
      tags: Array.isArray(input.tags) ? input.tags : [],
      aiSummary: input.aiSummary,
      createdAt: now,
      updatedAt: now,
    };
  }

  updateNote(id: string, patch: UpdateNoteInput): MediaNote | null {
    const existing = this.getNote(id);
    if (!existing) return null;

    const now = new Date().toISOString();
    const title = patch.title !== undefined ? patch.title : existing.note.title;
    const author = patch.author !== undefined ? patch.author || null : existing.note.author || null;
    const coverUrl = patch.coverUrl !== undefined ? patch.coverUrl || null : existing.note.coverUrl || null;
    const summary = patch.summary !== undefined ? patch.summary || null : existing.note.summary || null;
    const tags = patch.tags !== undefined ? patch.tags : existing.note.tags;
    const aiSummary = patch.aiSummary !== undefined ? patch.aiSummary : existing.note.aiSummary;

    this.db
      .prepare(`
        UPDATE notes
        SET title = ?, author = ?, cover_url = ?, summary = ?, tags_json = ?, ai_summary_json = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(title, author, coverUrl, summary, JSON.stringify(tags), aiSummary ? JSON.stringify(aiSummary) : null, now, id);

    return {
      ...existing.note,
      title,
      author: author || undefined,
      coverUrl: coverUrl || undefined,
      summary: summary || undefined,
      tags,
      aiSummary,
      updatedAt: now,
    };
  }

  deleteNote(id: string): boolean {
    const result = this.db.prepare('DELETE FROM notes WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  addAnchor(noteId: string, input: CreateAnchorInput): NoteAnchor {
    const note = this.db.prepare('SELECT id FROM notes WHERE id = ?').get(noteId);
    if (!note) throw new Error(`Note not found: ${noteId}`);

    const now = new Date().toISOString();
    const id = input.id?.trim() || randomUUID();
    const sortOrder = input.sortOrder ?? 0;
    const timeSeconds = input.timeSeconds ?? null;
    const quoteText = input.quoteText || null;

    this.db
      .prepare(`
        INSERT INTO note_anchors (id, note_id, type, time_seconds, quote_text, content_markdown, sort_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(id, noteId, input.type, timeSeconds, quoteText, input.contentMarkdown, sortOrder, now, now);

    this.db.prepare('UPDATE notes SET updated_at = ? WHERE id = ?').run(now, noteId);

    return {
      id,
      noteId,
      type: input.type,
      timeSeconds: timeSeconds ?? undefined,
      quoteText: quoteText || undefined,
      contentMarkdown: input.contentMarkdown,
      sortOrder,
      createdAt: now,
      updatedAt: now,
    };
  }

  updateAnchor(anchorId: string, patch: UpdateAnchorInput): NoteAnchor | null {
    const row = this.db.prepare('SELECT * FROM note_anchors WHERE id = ?').get(anchorId) as unknown as AnchorRow | undefined;
    if (!row) return null;

    const now = new Date().toISOString();
    const type = patch.type || row.type;
    const timeSeconds = patch.timeSeconds !== undefined ? patch.timeSeconds : row.time_seconds;
    const quoteText = patch.quoteText !== undefined ? patch.quoteText || null : row.quote_text;
    const contentMarkdown = patch.contentMarkdown !== undefined ? patch.contentMarkdown : row.content_markdown;
    const sortOrder = patch.sortOrder !== undefined ? patch.sortOrder : row.sort_order;

    this.db
      .prepare(`
        UPDATE note_anchors
        SET type = ?, time_seconds = ?, quote_text = ?, content_markdown = ?, sort_order = ?, updated_at = ?
        WHERE id = ?
      `)
      .run(type, timeSeconds, quoteText, contentMarkdown, sortOrder, now, anchorId);

    this.db.prepare('UPDATE notes SET updated_at = ? WHERE id = ?').run(now, row.note_id);

    return {
      id: anchorId,
      noteId: row.note_id,
      type: type as any,
      timeSeconds: timeSeconds !== null ? Number(timeSeconds) : undefined,
      quoteText: quoteText || undefined,
      contentMarkdown,
      sortOrder,
      createdAt: row.created_at,
      updatedAt: now,
    };
  }

  deleteAnchor(anchorId: string): boolean {
    const row = this.db.prepare('SELECT note_id FROM note_anchors WHERE id = ?').get(anchorId) as unknown as { note_id: string } | undefined;
    if (!row) return false;
    const result = this.db.prepare('DELETE FROM note_anchors WHERE id = ?').run(anchorId);
    if (Number(result.changes) > 0) {
      this.db.prepare('UPDATE notes SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), row.note_id);
      return true;
    }
    return false;
  }

  listAnchors(noteId: string): NoteAnchor[] {
    const rows = this.db
      .prepare('SELECT * FROM note_anchors WHERE note_id = ? ORDER BY sort_order ASC, time_seconds ASC, created_at ASC')
      .all(noteId) as unknown as AnchorRow[];

    return rows.map((row) => ({
      id: row.id,
      noteId: row.note_id,
      type: row.type as any,
      timeSeconds: row.time_seconds !== null ? Number(row.time_seconds) : undefined,
      quoteText: row.quote_text || undefined,
      contentMarkdown: row.content_markdown,
      sortOrder: row.sort_order,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  exportMarkdown(noteId: string): string {
    const data = this.getNote(noteId);
    if (!data) throw new Error(`Note not found: ${noteId}`);
    const { note, anchors } = data;

    const lines: string[] = [];
    lines.push(`# ${note.title}\n`);
    lines.push(`> **来源链接**：[${note.sourceUrl}](${note.sourceUrl})  `);
    if (note.author) lines.push(`> **作者 / UP主**：${note.author}  `);
    lines.push(`> **平台**：${note.sourceType.toUpperCase()}  `);
    lines.push(`> **记录时间**：${note.createdAt}  `);
    if (note.tags && note.tags.length > 0) {
      lines.push(`> **标签**：${note.tags.map((t) => `#${t}`).join(' ')}  `);
    }
    lines.push('\n---\n');

    if (note.summary) {
      lines.push('## 📝 概览摘要\n');
      lines.push(`${note.summary}\n`);
    }

    if (note.aiSummary) {
      lines.push('## 🤖 AI 智能提炼\n');
      if (note.aiSummary.keyTakeaways && note.aiSummary.keyTakeaways.length > 0) {
        lines.push('### 📌 核心要点 (Key Takeaways)');
        for (const item of note.aiSummary.keyTakeaways) {
          lines.push(`- ${item}`);
        }
        lines.push('');
      }

      if (note.aiSummary.outline && note.aiSummary.outline.length > 0) {
        lines.push('### ⏱️ 章节结构目录');
        for (const sec of note.aiSummary.outline) {
          const timeStr = sec.timeSeconds !== undefined ? `\`[${formatTimeSeconds(sec.timeSeconds)}]\` ` : '';
          lines.push(`- ${timeStr}**${sec.title}**：${sec.summary}`);
        }
        lines.push('');
      }
    }

    if (anchors.length > 0) {
      lines.push('## ⏱️ 视听时间戳与精读打点笔记\n');
      for (const anchor of anchors) {
        if (anchor.type === 'timestamp' && anchor.timeSeconds !== undefined) {
          lines.push(`### \`[${formatTimeSeconds(anchor.timeSeconds)}]\` 打点记录`);
        } else if (anchor.type === 'highlight') {
          lines.push(`### 🎯 重点划线标注`);
        } else {
          lines.push(`### 📌 笔记记录`);
        }

        if (anchor.quoteText) {
          lines.push(`> ${anchor.quoteText.split('\n').join('\n> ')}\n`);
        }

        if (anchor.contentMarkdown) {
          lines.push(`${anchor.contentMarkdown}\n`);
        }
      }
    }

    return lines.join('\n');
  }

  close(): void {
    this.db.close();
  }
}
