import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

export interface CommandResult {
  stdout: string;
  stderr: string;
}

export type CommandRunner = (
  file: string,
  args: string[],
  options: { timeout: number; maxBuffer: number },
) => Promise<CommandResult>;

type QueuePredicate = (file: string, args: string[]) => boolean;

export function openCliCommand(opencliBin: string | undefined, args: string[]): { file: string; args: string[] } {
  if (opencliBin) return { file: opencliBin, args };
  const windowsMain = windowsOpenCliMain();
  if (windowsMain) return { file: process.execPath, args: [windowsMain, ...args] };
  return { file: 'opencli', args };
}

const execFileRunner: CommandRunner = async (file, args, options) => {
  const execFileAsync = promisify(execFile);
  const result = await execFileAsync(file, args, {
    timeout: options.timeout,
    maxBuffer: options.maxBuffer,
    windowsHide: true,
  });
  return {
    stdout: String(result.stdout),
    stderr: String(result.stderr),
  };
};

export const defaultRunner: CommandRunner = createQueuedRunner(execFileRunner, isOpenCliInvocation);

export interface QueuedRunnerOptions {
  /** 每次排队执行前的等待毫秒数；用于降低被平台判定为机器人的概率。 */
  delayMs?: () => number;
}

export function createQueuedRunner(
  baseRunner: CommandRunner,
  shouldQueue: QueuePredicate,
  options: QueuedRunnerOptions = {},
): CommandRunner {
  const resolveDelayMs = options.delayMs ?? defaultThrottleDelayMs;
  let tail: Promise<void> = Promise.resolve();
  return async (file, args, runOptions) => {
    if (!shouldQueue(file, args)) return baseRunner(file, args, runOptions);

    const previous = tail;
    let release: () => void = () => undefined;
    tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous.catch(() => undefined);
    try {
      const waitMs = resolveDelayMs();
      if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
      return await baseRunner(file, args, runOptions);
    } finally {
      release();
    }
  };
}

/**
 * 基础延迟 + 随机抖动。固定节奏会被平台识别成机器人，所以默认带抖动。
 * WATCHTOWER_OPENCLI_DELAY_MS  基础等待（默认 0，即不等待）
 * WATCHTOWER_OPENCLI_JITTER_MS 额外随机上限（默认 0）
 */
export function defaultThrottleDelayMs(): number {
  const base = positiveNumberFromEnv('WATCHTOWER_OPENCLI_DELAY_MS');
  const jitter = positiveNumberFromEnv('WATCHTOWER_OPENCLI_JITTER_MS');
  const random = jitter > 0 ? Math.floor(Math.random() * jitter) : 0;
  return base + random;
}

function positiveNumberFromEnv(name: string): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return 0;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

export function isOpenCliInvocation(file: string, args: string[]): boolean {
  const executable = basename(file).toLocaleLowerCase();
  if (executable === 'opencli' || executable === 'opencli.cmd' || executable === 'opencli.ps1') return true;
  return args.some((arg) => arg.includes('@jackwener') && arg.includes('opencli') && arg.endsWith('main.js'));
}

function windowsOpenCliMain(): string | undefined {
  if (process.platform !== 'win32') return undefined;
  const appData = process.env.APPDATA;
  if (!appData) return undefined;
  const main = join(appData, 'npm', 'node_modules', '@jackwener', 'opencli', 'dist', 'src', 'main.js');
  return existsSync(main) ? main : undefined;
}
