import type { OutboxItem } from '@watchtower-mcp/core';
import { formatNotificationMessages, formatNotificationText } from '../outbox-preview.js';
import { isSafePublicUrl } from '../ssrf.js';
import type { ChannelDeliveryResult, NotificationChannelProvider, WebhookChannelOptions } from '../types.js';

export class WebhookNotificationProvider implements NotificationChannelProvider {
  readonly id: string;
  readonly type = 'webhook';

  constructor(
    id = 'webhook',
    private options: Partial<WebhookChannelOptions> = {},
  ) {
    this.id = id;
  }

  isConfigured(): boolean {
    return Boolean(this.options.url?.trim());
  }

  updateOptions(options: Partial<WebhookChannelOptions>): void {
    this.options = { ...this.options, ...options };
  }

  async sendItem(item: OutboxItem): Promise<ChannelDeliveryResult> {
    const url = this.options.url?.trim();
    if (!url) {
      return { ok: false, error: 'Webhook URL 未配置' };
    }

    const check = isSafePublicUrl(url);
    if (!check.ok) {
      return { ok: false, error: `SSRF 防护拦截: ${check.reason}` };
    }

    const payload = this.buildPayload(item);
    const timeoutMs = this.options.timeoutMs ?? 10_000;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Watchtower-Notification-Bot/1.0',
          ...(this.options.headers ?? {}),
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        return {
          ok: false,
          error: `Webhook HTTP ${response.status}: ${text.slice(0, 200)}`,
        };
      }

      return { ok: true, sentMessageIndexes: [0] };
    } catch (err: any) {
      if (err.name === 'AbortError') {
        return { ok: false, error: `Webhook 请求超时 (${timeoutMs}ms)` };
      }
      return { ok: false, error: `Webhook 发送失败: ${err?.message || String(err)}` };
    } finally {
      clearTimeout(timer);
    }
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    const url = this.options.url?.trim();
    if (!url) return { ok: false, message: '请先填写 Webhook URL' };

    const check = isSafePublicUrl(url);
    if (!check.ok) return { ok: false, message: `SSRF 拦截: ${check.reason}` };

    const testPayload = {
      msgtype: 'text',
      text: { content: '【Watchtower 哨塔】通知渠道连通性测试成功！' },
      title: 'Watchtower 连通性测试',
      content: '【Watchtower 哨塔】通知渠道连通性测试成功！',
    };

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'Watchtower-Notification-Bot/1.0',
          ...(this.options.headers ?? {}),
        },
        body: JSON.stringify(testPayload),
      });

      if (!res.ok) {
        return { ok: false, message: `服务器返回状态码 HTTP ${res.status}` };
      }
      return { ok: true, message: 'Webhook 发送测试成功' };
    } catch (err: any) {
      return { ok: false, message: `网络连接失败: ${err?.message || String(err)}` };
    }
  }

  private buildPayload(item: OutboxItem): Record<string, unknown> {
    const text = formatNotificationText(item);
    const event = item.event;
    const url = this.options.url || '';

    // 适配飞书 Webhook
    if (url.includes('feishu.cn') || url.includes('larksuite.com')) {
      return {
        msg_type: 'text',
        content: { text },
      };
    }

    // 适配企业微信机器人 Webhook
    if (url.includes('weixin.qq.com') || url.includes('work.weixin.qq.com')) {
      return {
        msgtype: 'text',
        text: { content: text },
      };
    }

    // 适配钉钉机器人 Webhook
    if (url.includes('dingtalk.com')) {
      return {
        msgtype: 'text',
        text: { content: text },
      };
    }

    // 通用通用 Webhook Payload
    return {
      source: 'watchtower',
      taskId: item.taskId,
      eventId: item.eventId,
      title: event.title,
      author: event.author,
      body: text,
      url: event.url,
      publishedAt: event.publishedAt,
      capturedAt: event.capturedAt,
      reason: item.reason,
    };
  }
}
