import type {
  NotificationItemSendResult,
  NotificationPort,
  NotificationSendReport,
  OutboxItem,
} from '@watchtower-mcp/core';
import type { NotificationChannelProvider } from './types.js';

export interface CompositeNotificationPortOptions {
  defaultChannel?: string;
  providers?: NotificationChannelProvider[];
}

/**
 * 复合多渠道通知分发端口
 * 根据每条 OutboxItem 配置的 notification.channel 动态调度给对应通道 Provider
 */
export class CompositeNotificationPort implements NotificationPort {
  private readonly providers = new Map<string, NotificationChannelProvider>();
  private defaultChannel: string;

  constructor(options: CompositeNotificationPortOptions = {}) {
    this.defaultChannel = options.defaultChannel ?? 'in_app';
    for (const provider of options.providers ?? []) {
      this.registerProvider(provider);
    }
  }

  registerProvider(provider: NotificationChannelProvider): this {
    this.providers.set(provider.id, provider);
    return this;
  }

  getProvider(channelId: string): NotificationChannelProvider | undefined {
    return this.providers.get(channelId);
  }

  listProviders(): NotificationChannelProvider[] {
    return Array.from(this.providers.values());
  }

  setDefaultChannel(channel: string): void {
    this.defaultChannel = channel;
  }

  async send(items: OutboxItem[]): Promise<void> {
    const report = await this.sendWithResults(items);
    const failed = report.items.find((item) => !item.ok);
    if (failed) {
      throw new Error(failed.error ?? 'Notification delivery failed');
    }
  }

  async sendWithResults(items: OutboxItem[]): Promise<NotificationSendReport> {
    const results: NotificationItemSendResult[] = [];

    for (const item of items) {
      const channel = (item.notification?.channel || this.defaultChannel).trim();

      // noop 通道特殊处理：静默成功
      if (channel === 'noop') {
        results.push({
          itemId: item.id,
          ok: true,
          sentMessageIndexes: [0],
        });
        continue;
      }

      const provider = this.providers.get(channel);
      if (!provider) {
        results.push({
          itemId: item.id,
          ok: false,
          error: `未找到通知渠道 [${channel}] 的配置提供者`,
        });
        continue;
      }

      if (!provider.isConfigured()) {
        results.push({
          itemId: item.id,
          ok: false,
          error: `通知渠道 [${channel}] 未就绪或未完成必要配置`,
        });
        continue;
      }

      try {
        const res = await provider.sendItem(item);
        results.push({
          itemId: item.id,
          ok: res.ok,
          error: res.error,
          sentMessageIndexes: res.sentMessageIndexes,
        });
      } catch (err: any) {
        results.push({
          itemId: item.id,
          ok: false,
          error: `渠道 [${channel}] 发送异常: ${err?.message || String(err)}`,
        });
      }
    }

    return { items: results };
  }
}
