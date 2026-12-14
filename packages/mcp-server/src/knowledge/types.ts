export type NoteSourceType = 'bilibili' | 'youtube' | 'article' | 'rss' | 'other';

export type AnchorType = 'timestamp' | 'highlight';

export interface AiSummarySection {
  timeSeconds?: number;
  title: string;
  summary: string;
}

export interface AiSummaryData {
  outline: AiSummarySection[];
  keyTakeaways: string[];
  generatedAt: string;
  modelUsed: string;
}

export interface MediaNote {
  id: string;
  sourceUrl: string;
  sourceType: NoteSourceType | string;
  title: string;
  author?: string;
  coverUrl?: string;
  summary?: string;
  tags: string[];
  aiSummary?: AiSummaryData;
  createdAt: string;
  updatedAt: string;
}

export interface NoteAnchor {
  id: string;
  noteId: string;
  type: AnchorType;
  timeSeconds?: number;
  quoteText?: string;
  contentMarkdown: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface NoteWithAnchors {
  note: MediaNote;
  anchors: NoteAnchor[];
}

export interface CreateNoteInput {
  id?: string;
  sourceUrl: string;
  sourceType?: string;
  title: string;
  author?: string;
  coverUrl?: string;
  summary?: string;
  tags?: string[];
  aiSummary?: AiSummaryData;
}

export interface UpdateNoteInput {
  title?: string;
  author?: string;
  coverUrl?: string;
  summary?: string;
  tags?: string[];
  aiSummary?: AiSummaryData;
}

export interface CreateAnchorInput {
  id?: string;
  type: AnchorType;
  timeSeconds?: number;
  quoteText?: string;
  contentMarkdown: string;
  sortOrder?: number;
}

export interface UpdateAnchorInput {
  type?: AnchorType;
  timeSeconds?: number;
  quoteText?: string;
  contentMarkdown?: string;
  sortOrder?: number;
}

export interface NoteFilter {
  sourceType?: string;
  tag?: string;
  search?: string;
  limit?: number;
  offset?: number;
}
