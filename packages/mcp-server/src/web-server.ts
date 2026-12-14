#!/usr/bin/env node
import { createWatchtowerHttpServer } from './http-server.js';
import { assertSafeWebExposure } from './startup-safety.js';

const port = Number(process.env.WATCHTOWER_WEB_PORT ?? '8788');
const host = process.env.WATCHTOWER_WEB_HOST ?? '127.0.0.1';

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('WATCHTOWER_WEB_PORT must be an integer from 1 to 65535');
}

const allowRealNotifications = process.env.WATCHTOWER_ALLOW_REAL_NOTIFICATIONS === '1';
const authRequired = Boolean(process.env.WATCHTOWER_WEB_TOKEN?.trim());
assertSafeWebExposure({ host, authRequired });
const server = createWatchtowerHttpServer({ allowRealNotifications });
server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Watchtower Web Admin is already running on http://${host}:${port}`);
    console.error('Open that URL in your browser, or stop the old web/service terminal before starting a new one.');
    process.exit(1);
  }
  throw error;
});

server.listen(port, host, () => {
  console.log(`Watchtower Web Admin listening on http://${host}:${port}`);
  console.log(`Real notifications ${allowRealNotifications ? 'enabled' : 'disabled'}`);
  console.log(`Web auth ${authRequired ? 'enabled' : 'disabled'}`);
});
