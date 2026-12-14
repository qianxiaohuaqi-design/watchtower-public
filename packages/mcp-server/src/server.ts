#!/usr/bin/env node
import { WatchtowerController } from './controller.js';
import { resolveDefaultDataDir } from './paths.js';
import { PersonaStore } from './persona-store.js';
import { serveJsonRpc } from './stdio-json-rpc.js';

const dataDir = resolveDefaultDataDir();

await serveJsonRpc(new WatchtowerController({ dataDir }), {
  personaStore: new PersonaStore({
    dataDir,
    allowOpenClawSync: process.env.WATCHTOWER_ALLOW_OPENCLAW_PERSONA_SYNC === '1',
  }),
});
