import type { NotificationItemSendResult, NotificationSendReport, OutboxItem } from '@watchtower-mcp/core';

export interface ChannelDeliveryResult {
  ok: boolean;
  error?: string;
  sentMessageIndexes?: number[];
}

export interface NotificationChannelProvider {
  /** 唯一标识，如 'in_app'、'webhook'、'bark'、'weixin' */
  readonly id: string;
  /** 通道类型 */
  readonly type: string;
  /** 是否可用（例如检查配置是否完整） */
  isConfigured(): boolean;
  /** 发送单条出件箱通知 */
  sendItem(item: OutboxItem): Promise<ChannelDeliveryResult>;
  /** 连通性测试（可选） */
  testConnection?(options?: Record<string, unknown>): Promise<{ ok: boolean; message: string }>;
}

export interface WebhookChannelOptions {
  url: string;
  secret?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export interface BarkChannelOptions {
  serverUrl?: string; // 默认 https://api.day.app
  deviceKey: string;
  group?: string;
  sound?: string;
  icon?: string;
  timeoutMs?: number;
}

export interface InAppNotificationMessage {
  id: string;
  outboxItemId: string;
  taskId: string;
  eventId: string;
  title: string;
  body: string;
  url?: string;
  source?: string;
  read: boolean;
  createdAt: string;
}
