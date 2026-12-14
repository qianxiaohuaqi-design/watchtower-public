import type { OutboxItem } from '@watchtower-mcp/core';
import { formatNotificationText } from '../outbox-preview.js';
import { isSafePublicUrl } from '../ssrf.js';
import type { BarkChannelOptions, ChannelDeliveryResult, NotificationChannelProvider } from '../types.js';

export class BarkNotificationProvider implements NotificationChannelProvider {
  readonly id: string;
  readonly type = 'bark';

  constructor(
    id = 'bark',
    private options: Partial<BarkChannelOptions> = {},
  ) {
    this.id = id;
  }

  isConfigured(): boolean {
    return Boolean(this.options.deviceKey?.trim());
  }

  updateOptions(options: Partial<BarkChannelOptions>): void {
    this.options = { ...this.options, ...options };
  }

  async sendItem(item: OutboxItem): Promise<ChannelDeliveryResult> {
    const deviceKey = this.options.deviceKey?.trim();
    if (!deviceKey) {
      return { ok: false, error: 'Bark DeviceKey 未配置' };
    }

    const serverUrl = (this.options.serverUrl?.trim() || 'https://api.day.app').replace(/\/+$/, '');
    const check = isSafePublicUrl(serverUrl);
    if (!check.ok) {
      return { ok: false, error: `Bark 服务器地址不合法: ${check.reason}` };
    }

    const targetUrl = `${serverUrl}/${encodeURIComponent(deviceKey)}`;
    const event = item.event;
    const bodyText = formatNotificationText(item);

    const payload: Record<string, unknown> = {
      title: event.title ? `【Watchtower】${event.title}` : 'Watchtower 监控提醒',
      body: bodyText,
      group: this.options.group || 'Watchtower',
      url: event.url,
      icon: this.options.icon || 'https://raw.githubusercontent.com/favicon.ico',
    };
    if (this.options.sound) payload.sound = this.options.sound;

    const timeoutMs = this.options.timeoutMs ?? 10_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        return { ok: false, error: `Bark 推送失败 HTTP ${response.status}: ${text.slice(0, 100)}` };
      }

      return { ok: true, sentMessageIndexes: [0] };
    } catch (err: any) {
      if (err.name === 'AbortError') {
        return { ok: false, error: `Bark 推送超时 (${timeoutMs}ms)` };
      }
      return { ok: false, error: `Bark 推送网络错误: ${err?.message || String(err)}` };
    } finally {
      clearTimeout(timer);
    }
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    const deviceKey = this.options.deviceKey?.trim();
    if (!deviceKey) return { ok: false, message: '请先填写 Bark DeviceKey' };

    const serverUrl = (this.options.serverUrl?.trim() || 'https://api.day.app').replace(/\/+$/, '');
    const targetUrl = `${serverUrl}/${encodeURIComponent(deviceKey)}`;

    try {
      const res = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Watchtower 哨塔',
          body: 'Bark 通知渠道连通性测试成功！',
          group: 'Watchtower',
        }),
      });

      if (!res.ok) {
        return { ok: false, message: `Bark 服务器返回 HTTP ${res.status}` };
      }
      return { ok: true, message: 'Bark 测试推送成功，请检查手机接收' };
    } catch (err: any) {
      return { ok: false, message: `连接失败: ${err?.message || String(err)}` };
    }
  }
}
