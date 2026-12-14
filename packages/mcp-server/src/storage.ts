import { resolve } from 'node:path';
import {
  EMPTY_MONITOR_STATE,
  JsonFileStore,
  SqliteJsonStore,
  type AiModelConfigFile,
  type AiReviewTaskFile,
  type MonitorState,
  type Store,
  type TaskFile,
} from '@watchtower-mcp/core';

export type WatchtowerStoreBackend = 'json' | 'sqlite';

export interface WatchtowerStores {
  taskStore: Store<TaskFile>;
  aiReviewTaskStore: Store<AiReviewTaskFile>;
  aiModelConfigStore: Store<AiModelConfigFile>;
  stateStore: Store<MonitorState>;
  backend: WatchtowerStoreBackend;
  sqlitePath?: string;
}

export interface CreateWatchtowerStoresOptions {
  dataDir: string;
  backend?: WatchtowerStoreBackend;
  env?: NodeJS.ProcessEnv;
}

export function createWatchtowerStores(options: CreateWatchtowerStoresOptions): WatchtowerStores {
  const env = options.env ?? process.env;
  const backend = options.backend ?? storeBackendFromEnv(env);
  if (backend === 'sqlite') {
    const sqlitePath = env.WATCHTOWER_SQLITE_PATH?.trim() || resolve(options.dataDir, 'watchtower.sqlite');
    return {
      backend,
      sqlitePath,
      taskStore: new SqliteJsonStore<TaskFile>(sqlitePath, 'tasks', { tasks: [] }),
      aiReviewTaskStore: new SqliteJsonStore<AiReviewTaskFile>(sqlitePath, 'ai-review-tasks', { reviewTasks: [] }),
      aiModelConfigStore: new SqliteJsonStore<AiModelConfigFile>(sqlitePath, 'ai-model-configs', { modelConfigs: [] }),
      stateStore: new SqliteJsonStore<MonitorState>(sqlitePath, 'state', EMPTY_MONITOR_STATE),
    };
  }
  return {
    backend,
    taskStore: new JsonFileStore(resolve(options.dataDir, 'tasks.json'), { tasks: [] }),
    aiReviewTaskStore: new JsonFileStore(resolve(options.dataDir, 'ai-review-tasks.json'), { reviewTasks: [] }),
    aiModelConfigStore: new JsonFileStore(resolve(options.dataDir, 'ai-model-configs.json'), { modelConfigs: [] }),
    stateStore: new JsonFileStore(resolve(options.dataDir, 'state.json'), EMPTY_MONITOR_STATE),
  };
}

function storeBackendFromEnv(env: NodeJS.ProcessEnv): WatchtowerStoreBackend {
  const value = env.WATCHTOWER_STORE_BACKEND?.trim().toLowerCase();
  if (!value || value === 'json') return 'json';
  if (value === 'sqlite') return 'sqlite';
  throw new Error('WATCHTOWER_STORE_BACKEND must be "json" or "sqlite"');
}
