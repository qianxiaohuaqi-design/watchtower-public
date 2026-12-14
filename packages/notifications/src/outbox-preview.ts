import type { OutboxItem } from '@watchtower-mcp/core';

export interface OutboxPreview {
  id: string;
  taskId: string;
  eventId: string;
  status: string;
  attempts: number;
  reason: string;
  title?: string;
  author?: string;
  url?: string;
  publishedAt?: string;
  capturedAt: string;
  notificationText: string;
  notificationMessages: string[];
}

export function previewOutbox(items: OutboxItem[]): OutboxPreview[] {
  return items.map((item) => {
    const event = item.event;
    return {
      id: item.id,
      taskId: item.taskId,
      eventId: item.eventId,
      status: item.status,
      attempts: item.attempts,
      reason: item.reason,
      title: event.title,
      author: event.author,
      url: scrubUrl(event.url),
      publishedAt: event.publishedAt,
      capturedAt: event.capturedAt,
      notificationText: formatNotificationText(item),
      notificationMessages: formatNotificationMessages(item),
    };
  });
}

export function formatNotificationText(item: OutboxItem): string {
  const template = item.notification?.template?.trim();
  if (template) return renderTemplate(template, item).slice(0, 3900);

  const event = item.event;
  const lines = [
    '发现新的 Watchtower 监控结果',
    event.source ? `来源：${event.source}` : undefined,
    event.title ? `标题：${event.title}` : undefined,
    event.author ? `作者：${event.author}` : undefined,
    event.publishedAt ? `发布时间：${event.publishedAt.slice(0, 10)}` : undefined,
    event.url ? `链接：${scrubUrl(event.url)}` : undefined,
    event.imageUrls?.[0] ? `图片：${scrubUrl(event.imageUrls[0]) ?? event.imageUrls[0]}` : undefined,
    `原因：${item.reason}`,
  ].filter((line): line is string => Boolean(line));
  return lines.join('\n').slice(0, 3900);
}

export function formatNotificationMessages(item: OutboxItem): string[] {
  const text = formatNotificationText(item);
  if (item.notification?.deliveryMode !== 'split_blocks') return [text];
  const blocks = text
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => part.slice(0, 3900));
  return blocks.length ? blocks.slice(0, 10) : [text];
}

function renderTemplate(template: string, item: OutboxItem): string {
  const event = item.event;
  const imageUrls = (event.imageUrls ?? []).map((url) => scrubUrl(url) ?? url).filter(Boolean);
  const values: Record<string, string> = {
    title: event.title || '',
    source: event.source || '',
    author: event.author || '',
    url: scrubUrl(event.url) || '',
    reason: item.reason || '',
    publishedAt: event.publishedAt || '',
    publishedDate: event.publishedAt ? event.publishedAt.slice(0, 10) : '',
    capturedAt: event.capturedAt || '',
    body: event.body || '',
    firstImage: imageUrls[0] || '',
    imageUrls: imageUrls.join('\n'),
    extractedCode: extractUsefulCode(event.body || event.title || ''),
  };
  return template.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (_match, key: string) => values[key] ?? '');
}

function extractUsefulCode(text: string): string {
  // 1) 优先取带标签的码，例如「兑换码：ABC123」
  const labeled = text.match(/(?:柔造码|口令|兑换码|福利码|暗号|码)[:：\s]*([A-Za-z0-9_-]{3,32})/i);
  if (labeled?.[1]) return labeled[1];
  // 2) 再取正文里裸的短码，例如「RZFJEPY855」（大写字母+数字、长度 8-24）
  const standalone = text.match(/\b(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*[0-9])[A-Z0-9]{8,24}\b/g);
  if (standalone?.length) return [...new Set(standalone)].slice(0, 8).join(' ');
  return '';
}

function scrubUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return undefined;
  }
}
