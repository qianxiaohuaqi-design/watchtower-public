export interface StartupSafetyOptions {
  host: string;
  authRequired: boolean;
  allowedHostsConfigured?: boolean;
}

export function assertSafeWebExposure(options: StartupSafetyOptions): void {
  if (isLoopbackHost(options.host)) return;

  if (!options.authRequired) {
    throw new Error(
      'WATCHTOWER_WEB_TOKEN is required when WATCHTOWER_WEB_HOST is not a loopback address. ' +
        'Bind to 127.0.0.1 for local-only use, or set WATCHTOWER_WEB_TOKEN before exposing the admin server.',
    );
  }

  if (!options.allowedHostsConfigured) {
    throw new Error(
      'WATCHTOWER_WEB_ALLOWED_HOSTS is required when WATCHTOWER_WEB_HOST is not a loopback address. ' +
        'Set it to the exact hostnames allowed to reach the Watchtower admin server.',
    );
  }
}

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === '' || normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1' || normalized === '[::1]';
}
