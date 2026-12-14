import {
  BarkNotificationProvider,
  CompositeNotificationPort,
  InAppNotificationProvider,
  OpenClawWeixinNotificationPort,
  WebhookNotificationProvider,
} from '@watchtower-mcp/notifications';
import type { NotificationPort } from '@watchtower-mcp/core';

export interface MultiChannelNotificationSetup {
  compositePort: CompositeNotificationPort;
  inAppProvider: InAppNotificationProvider;
  autoFlushNotifications: boolean;
  weixinConfigured: boolean;
  webhookConfigured: boolean;
  barkConfigured: boolean;
}

export function createMultiChannelNotificationSetup(options: {
  env?: NodeJS.ProcessEnv;
  allowRealNotifications: boolean;
}): MultiChannelNotificationSetup {
  const env = options.env ?? process.env;
  const inAppProvider = new InAppNotificationProvider('in_app');
  const compositePort = new CompositeNotificationPort({
    defaultChannel: 'in_app',
    providers: [inAppProvider],
  });

  // Webhook 渠道
  const webhookUrl = env.WATCHTOWER_WEBHOOK_URL?.trim();
  let webhookConfigured = false;
  if (webhookUrl) {
    compositePort.registerProvider(new WebhookNotificationProvider('webhook', { url: webhookUrl }));
    webhookConfigured = true;
  }

  // Bark 渠道
  const barkKey = env.WATCHTOWER_BARK_KEY?.trim();
  let barkConfigured = false;
  if (barkKey) {
    compositePort.registerProvider(new BarkNotificationProvider('bark', {
      deviceKey: barkKey,
      serverUrl: env.WATCHTOWER_BARK_SERVER?.trim(),
    }));
    barkConfigured = true;
  }

  // 微信 Legacy 渠道（受控）
  const legacyWeixin = createServiceNotificationSetup(options);
  const weixinConfigured = legacyWeixin.weixinNotificationsConfigured;
  if (legacyWeixin.notificationPort) {
    compositePort.registerProvider(legacyWeixin.notificationPort);
  }

  return {
    compositePort,
    inAppProvider,
    autoFlushNotifications: true, // 站内信与通用 Webhook 随时可安全自动刷新
    weixinConfigured,
    webhookConfigured,
    barkConfigured,
  };
}

export interface ServiceNotificationSetup {
  notificationPort?: OpenClawWeixinNotificationPort;
  autoFlushNotifications: boolean;
  weixinNotificationsConfigured: boolean;
  reason?: string;
}

export function createServiceNotificationSetup(options: {
  env?: NodeJS.ProcessEnv;
  allowRealNotifications: boolean;
}): ServiceNotificationSetup {
  const env = options.env ?? process.env;
  const accountId = env.WATCHTOWER_WEIXIN_ACCOUNT ?? env.ROUZAO_WEIXIN_ACCOUNT ?? '';
  const target = env.WATCHTOWER_WEIXIN_TARGET ?? env.ROUZAO_WEIXIN_TARGET ?? '';

  if (!accountId || !target) {
    return disabledNotificationSetup('weixin account and target are not explicitly configured');
  }
  if (!options.allowRealNotifications) {
    return disabledNotificationSetup('WATCHTOWER_ALLOW_REAL_NOTIFICATIONS is not enabled');
  }
  if (env.WATCHTOWER_WEIXIN_DRY_RUN !== '0') {
    return disabledNotificationSetup('WATCHTOWER_WEIXIN_DRY_RUN is not disabled');
  }

  return {
    notificationPort: new OpenClawWeixinNotificationPort({
      openclawBin: env.OPENCLAW_BIN,
      accountId,
      target,
      contextTokenFile: env.WATCHTOWER_WEIXIN_CONTEXT_TOKEN_FILE,
      dryRun: false,
      timeoutMs: parseOptionalPositiveInteger(env.WATCHTOWER_WEIXIN_TIMEOUT_MS, 'WATCHTOWER_WEIXIN_TIMEOUT_MS') ?? 120_000,
    }),
    autoFlushNotifications: true,
    weixinNotificationsConfigured: true,
  };
}

function disabledNotificationSetup(reason: string): ServiceNotificationSetup {
  return {
    autoFlushNotifications: false,
    weixinNotificationsConfigured: false,
    reason,
  };
}

function parseOptionalPositiveInteger(value: string | undefined, name: string): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer`);
  return parsed;
}
