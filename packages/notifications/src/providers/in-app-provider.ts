import type { OutboxItem } from '@watchtower-mcp/core';
import { formatNotificationText } from '../outbox-preview.js';
import type { ChannelDeliveryResult, InAppNotificationMessage, NotificationChannelProvider } from '../types.js';

export class InAppNotificationProvider implements NotificationChannelProvider {
  readonly id: string;
  readonly type = 'in_app';
  private messages: InAppNotificationMessage[] = [];
  private readonly maxRetained: number;

  constructor(id = 'in_app', maxRetained = 200) {
    this.id = id;
    this.maxRetained = maxRetained;
  }

  isConfigured(): boolean {
    return true; // 站内信原生开箱即用
  }

  async sendItem(item: OutboxItem): Promise<ChannelDeliveryResult> {
    const text = formatNotificationText(item);
    const event = item.event;

    const message: InAppNotificationMessage = {
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      outboxItemId: item.id,
      taskId: item.taskId,
      eventId: item.eventId,
      title: event.title || '监控新发现',
      body: text,
      url: event.url,
      source: event.source,
      read: false,
      createdAt: new Date().toISOString(),
    };

    this.messages.unshift(message);
    if (this.messages.length > this.maxRetained) {
      this.messages.length = this.maxRetained;
    }

    return { ok: true, sentMessageIndexes: [0] };
  }

  list(limit = 50): InAppNotificationMessage[] {
    return this.messages.slice(0, limit);
  }

  getUnread(): InAppNotificationMessage[] {
    return this.messages.filter((m) => !m.read);
  }

  getUnreadCount(): number {
    return this.messages.filter((m) => !m.read).length;
  }

  markAsRead(id: string): boolean {
    const msg = this.messages.find((m) => m.id === id);
    if (msg) {
      msg.read = true;
      return true;
    }
    return false;
  }

  markAllAsRead(): void {
    for (const msg of this.messages) {
      msg.read = true;
    }
  }

  clear(): void {
    this.messages = [];
  }
}
