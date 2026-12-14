import { resolve } from 'node:path';

export function devXhsDataDir(): string {
  return resolve(process.env.WATCHTOWER_DATA_DIR ?? resolve(process.env.INIT_CWD ?? process.cwd(), 'data/dev-xhs-opencli'));
}

export function devXhsTaskId(query: string): string {
  return `xhs-search:${slug(query)}`;
}

function slug(value: string): string {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash.toString(16);
}
