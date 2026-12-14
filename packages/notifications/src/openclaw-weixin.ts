import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { NotificationItemSendResult, NotificationPort, NotificationSendReport, OutboxItem } from '@watchtower-mcp/core';
import { formatNotificationMessages } from './outbox-preview.js';
import type { ChannelDeliveryResult, NotificationChannelProvider } from './types.js';

export interface CommandResult {
  stdout: string;
  stderr: string;
}

export type CommandRunner = (
  file: string,
  args: string[],
  options: { timeout: number; maxBuffer: number },
) => Promise<CommandResult>;

export interface OpenClawWeixinNotificationOptions {
  openclawBin?: string;
  accountId: string;
  target: string;
  contextTokenFile?: string;
  dryRun?: boolean;
  timeoutMs?: number;
  runner?: CommandRunner;
}

export interface DryRunSend {
  file: string;
  args: string[];
  text: string;
}

export class OpenClawWeixinNotificationPort implements NotificationPort, NotificationChannelProvider {
  readonly id = 'weixin';
  readonly type = 'openclaw_weixin';
  readonly dryRunSends: DryRunSend[] = [];

  constructor(private readonly options: OpenClawWeixinNotificationOptions) {
    validateRequired('accountId', options.accountId);
    validateRequired('target', options.target);
  }

  isConfigured(): boolean {
    return Boolean(this.options.accountId && this.options.target);
  }

  async sendItem(item: OutboxItem): Promise<ChannelDeliveryResult> {
    const report = await this.sendWithResults([item]);
    const res = report.items[0];
    return {
      ok: res?.ok ?? false,
      error: res?.error,
      sentMessageIndexes: res?.sentMessageIndexes,
    };
  }

  async send(items: OutboxItem[]): Promise<void> {
    const report = await this.sendWithResults(items);
    const failed = report.items.find((item) => !item.ok);
    if (failed) throw new Error(failed.error ?? 'OpenClaw Weixin notification failed');
  }

  async sendWithResults(items: OutboxItem[]): Promise<NotificationSendReport> {
    const results: NotificationItemSendResult[] = [];
    for (const item of items) {
      const sentMessageIndexes = new Set(item.delivery?.sentMessageIndexes ?? []);
      const messages = formatNotificationMessages(item);
      let failure: string | undefined;
      for (const [index, message] of messages.entries()) {
        if (sentMessageIndexes.has(index)) continue;
        try {
          await this.sendText(message);
          sentMessageIndexes.add(index);
        } catch (error) {
          failure = safeErrorMessage(error);
          break;
        }
      }
      results.push({
        itemId: item.id,
        ok: !failure,
        ...(failure ? { error: failure } : {}),
        sentMessageIndexes: [...sentMessageIndexes].sort((left, right) => left - right),
      });
    }
    return { items: results };
  }

  private async sendText(text: string): Promise<void> {
    const command = resolveOpenClawCommand(this.options.openclawBin);
    const target = resolveExactWeixinTarget(this.options.target, this.options.accountId, this.options.contextTokenFile);
    const args = [
      ...command.argsPrefix,
      'message',
      'send',
      '--channel',
      'openclaw-weixin',
      '--account',
      this.options.accountId,
      '--target',
      target,
      '--message',
      text,
      '--json',
    ];
    const file = command.file;
    if (this.options.dryRun ?? true) {
      this.dryRunSends.push({ file, args, text });
      return;
    }
    const runner = this.options.runner ?? defaultRunner;
    await runner(file, args, {
      timeout: this.options.timeoutMs ?? 30_000,
      maxBuffer: 1024 * 1024,
    });
  }
}

export function createOpenClawWeixinNotificationPortFromEnv(env: NodeJS.ProcessEnv = process.env): OpenClawWeixinNotificationPort {
  return new OpenClawWeixinNotificationPort({
    openclawBin: env.OPENCLAW_BIN,
    accountId: env.WATCHTOWER_WEIXIN_ACCOUNT ?? env.ROUZAO_WEIXIN_ACCOUNT ?? '',
    target: env.WATCHTOWER_WEIXIN_TARGET ?? env.ROUZAO_WEIXIN_TARGET ?? '',
    contextTokenFile: env.WATCHTOWER_WEIXIN_CONTEXT_TOKEN_FILE,
    dryRun: env.WATCHTOWER_WEIXIN_DRY_RUN !== '0',
    timeoutMs: parseOptionalPositiveInteger(env.WATCHTOWER_WEIXIN_TIMEOUT_MS),
  });
}

function validateRequired(name: string, value: string): void {
  if (!value || value.trim().length === 0) throw new Error(`${name} is required`);
  if (value.length > 256) throw new Error(`${name} is too long`);
}

function resolveOpenClawCommand(openclawBin: string | undefined): { file: string; argsPrefix: string[] } {
  if (openclawBin?.endsWith('.mjs')) return { file: process.execPath, argsPrefix: [openclawBin] };
  if (openclawBin) return { file: openclawBin, argsPrefix: [] };
  const windowsEntrypoint = defaultWindowsOpenClawEntrypoint();
  if (windowsEntrypoint) return { file: process.execPath, argsPrefix: [windowsEntrypoint] };
  return { file: 'openclaw', argsPrefix: [] };
}

function defaultWindowsOpenClawEntrypoint(): string | undefined {
  if (process.platform !== 'win32') return undefined;
  const candidates = [
    process.env.OPENCLAW_ENTRYPOINT ?? '',
    join(process.env.LOCALAPPDATA ?? '', 'pnpm', 'global', '5', 'node_modules', 'openclaw', 'openclaw.mjs'),
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate));
}

function resolveExactWeixinTarget(target: string, accountId: string, contextTokenFile: string | undefined): string {
  const normalizedTarget = stripUserPrefix(target).trim();
  if (!normalizedTarget) return target;
  const tokenFile = contextTokenFile ?? defaultWeixinContextTokenFile(accountId);
  if (!tokenFile || !existsSync(tokenFile)) return normalizedTarget;

  try {
    const tokenMap = JSON.parse(readFileSync(tokenFile, 'utf8')) as Record<string, unknown>;
    const exactKey = Object.keys(tokenMap).find((key) => key.toLocaleLowerCase() === normalizedTarget.toLocaleLowerCase());
    return exactKey ?? normalizedTarget;
  } catch {
    return normalizedTarget;
  }
}

function stripUserPrefix(target: string): string {
  return target.startsWith('user:') ? target.slice('user:'.length) : target;
}

function defaultWeixinContextTokenFile(accountId: string): string | undefined {
  if (!accountId) return undefined;
  const openclawHome = process.env.OPENCLAW_HOME || join(homedir(), '.openclaw');
  return join(openclawHome, 'openclaw-weixin', 'accounts', `${accountId}.context-tokens.json`);
}

const execFileAsync = promisify(execFile);

async function defaultRunner(file: string, args: string[], options: { timeout: number; maxBuffer: number }): Promise<CommandResult> {
  try {
    const result = await execFileAsync(file, args, {
      timeout: options.timeout,
      maxBuffer: options.maxBuffer,
      windowsHide: true,
    });
    return {
      stdout: String(result.stdout),
      stderr: String(result.stderr),
    };
  } catch (error) {
    throw new Error(formatCommandError(error));
  }
}

export function formatCommandError(error: unknown): string {
  if (!isCommandError(error)) return error instanceof Error ? error.message : String(error);
  const parts = [
    error.code ? `code=${error.code}` : undefined,
    error.signal ? `signal=${error.signal}` : undefined,
    error.killed === true ? 'killed=true' : undefined,
    error.stderr ? `stderr=${truncate(String(error.stderr), 300)}` : undefined,
    error.stdout ? `stdout=${truncate(String(error.stdout), 300)}` : undefined,
    error.message ? `message=${truncate(error.message, 300)}` : undefined,
  ].filter((part): part is string => Boolean(part));
  return parts.join('; ') || 'OpenClaw command failed';
}

function isCommandError(error: unknown): error is Error & {
  code?: string | number;
  signal?: string;
  killed?: boolean;
  stdout?: string | Buffer;
  stderr?: string | Buffer;
} {
  return typeof error === 'object' && error !== null;
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength)}...` : value;
}

function safeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500);
}

function parseOptionalPositiveInteger(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error('WATCHTOWER_WEIXIN_TIMEOUT_MS must be a positive integer');
  return parsed;
}
