import { resolve } from 'node:path';
import { MarketplaceWebAdapter, marketplaceWebPlatforms, type MarketplaceWebPlatform } from './marketplace-web.js';
import { runDevTask } from './dev-runner.js';

const platform = parsePlatform(process.argv[2]);
const url = process.argv[3];

if (!url) {
  throw new Error(`Usage: npm run dev:marketplace:run -- <${marketplaceWebPlatforms().join('|')}> <public-url>`);
}

const dataDir = resolve(process.env.WATCHTOWER_DATA_DIR ?? resolve(process.env.INIT_CWD ?? process.cwd(), 'data/dev-agent-reach'));

await runDevTask({
  dataDir,
  sourceType: `agent-reach:${platform}`,
  target: url,
  name: `${platform} 公开页面变化：${url}`,
  adapter: new MarketplaceWebAdapter(platform),
});

function parsePlatform(value: string | undefined): MarketplaceWebPlatform {
  const normalized = value?.trim().toLocaleLowerCase();
  if (normalized && marketplaceWebPlatforms().includes(normalized as MarketplaceWebPlatform)) {
    return normalized as MarketplaceWebPlatform;
  }
  throw new Error(`platform must be one of: ${marketplaceWebPlatforms().join(', ')}`);
}
