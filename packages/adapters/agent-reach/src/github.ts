import type { MonitorTask, NormalizedEvent, SourceAdapter } from '@watchtower-mcp/core';
import { FetchJsonClient, type JsonFetcher } from './v2ex.js';
import { isObject, normalizeDate, numberField, stableHash, stringField, type JsonObject } from './shared.js';

type GithubTargetKind = 'releases' | 'issues' | 'prs' | 'actions';

interface GithubTarget {
  kind: GithubTargetKind;
  owner: string;
  repo: string;
}

export class GithubAdapter implements SourceAdapter {
  constructor(private readonly fetcher: JsonFetcher = new FetchJsonClient()) {}

  async fetch(task: MonitorTask): Promise<NormalizedEvent[]> {
    const target = parseGithubTarget(task.source.target);
    const raw = await this.fetcher.fetchJson(githubApiUrl(target));
    return normalizeGithubItems(raw, target);
  }
}

export function normalizeGithubItems(raw: unknown, target: GithubTarget): NormalizedEvent[] {
  const rows = rowsForTarget(raw, target.kind);
  return rows.map((row) => normalizeGithubItem(row, target));
}

export function parseGithubTarget(value: string): GithubTarget {
  const trimmed = value.trim();
  const [maybeKind, maybeRepo] = trimmed.includes(':') ? trimmed.split(/:(.+)/, 2) : ['releases', trimmed];
  const kind = normalizeKind(maybeKind);
  const repoRef = normalizeRepoRef(maybeRepo);
  const match = repoRef.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (!match) {
    throw new Error('GitHub target must be owner/repo or releases:owner/repo, issues:owner/repo, prs:owner/repo, actions:owner/repo');
  }
  return { kind, owner: match[1], repo: match[2] };
}

function normalizeKind(value: string): GithubTargetKind {
  const kind = value.trim().toLocaleLowerCase();
  if (kind === 'release' || kind === 'releases') return 'releases';
  if (kind === 'issue' || kind === 'issues') return 'issues';
  if (kind === 'pr' || kind === 'prs' || kind === 'pulls' || kind === 'pull_requests') return 'prs';
  if (kind === 'action' || kind === 'actions' || kind === 'workflow' || kind === 'runs') return 'actions';
  throw new Error('GitHub target kind must be releases, issues, prs, or actions');
}

function normalizeRepoRef(value: string): string {
  const trimmed = value.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname !== 'github.com' && parsed.hostname !== 'www.github.com') return trimmed;
    const parts = parsed.pathname.split('/').filter(Boolean);
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : trimmed;
  } catch {
    return trimmed;
  }
}

function githubApiUrl(target: GithubTarget): string {
  const repo = `${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}`;
  switch (target.kind) {
    case 'releases':
      return `https://api.github.com/repos/${repo}/releases?per_page=30`;
    case 'issues':
      return `https://api.github.com/repos/${repo}/issues?state=open&per_page=30`;
    case 'prs':
      return `https://api.github.com/repos/${repo}/pulls?state=open&per_page=30`;
    case 'actions':
      return `https://api.github.com/repos/${repo}/actions/runs?per_page=30`;
  }
}

function rowsForTarget(raw: unknown, kind: GithubTargetKind): JsonObject[] {
  if (kind === 'actions' && isObject(raw) && Array.isArray(raw.workflow_runs)) {
    return raw.workflow_runs.filter(isObject);
  }
  if (!Array.isArray(raw)) return isObject(raw) ? [raw] : [];
  const rows = raw.filter(isObject);
  return kind === 'issues' ? rows.filter((row) => !isObject(row.pull_request)) : rows;
}

function normalizeGithubItem(row: JsonObject, target: GithubTarget): NormalizedEvent {
  const user = isObject(row.user) ? row.user : isObject(row.author) ? row.author : undefined;
  const htmlUrl = stringField(row, 'html_url');
  const title = titleForItem(row, target.kind);
  const body = stringField(row, 'body') ?? stringField(row, 'conclusion') ?? stringField(row, 'status');
  const id = String(numberField(row, 'id') ?? stringField(row, 'id') ?? stringField(row, 'node_id') ?? `fallback-${stableHash(JSON.stringify({ title: stableTitleForItem(row), body, htmlUrl }))}`);
  const capturedAt = new Date().toISOString();

  return {
    eventId: `github:${target.kind}:${target.owner}/${target.repo}:${id}`,
    source: 'github',
    sourceItemId: id,
    author: user ? stringField(user, 'login') : undefined,
    title,
    body,
    url: safeGithubUrl(htmlUrl),
    publishedAt: normalizeDate(stringField(row, 'published_at') ?? stringField(row, 'created_at') ?? stringField(row, 'run_started_at')),
    capturedAt,
    metadata: {
      sourceAdapter: 'agent-reach',
      owner: target.owner,
      repo: target.repo,
      targetKind: target.kind,
      state: stringField(row, 'state'),
      status: stringField(row, 'status'),
      conclusion: stringField(row, 'conclusion'),
      tagName: stringField(row, 'tag_name'),
      number: numberField(row, 'number') ?? numberField(row, 'run_number'),
    },
  };
}

function titleForItem(row: JsonObject, kind: GithubTargetKind): string | undefined {
  if (kind === 'actions') {
    const name = stringField(row, 'name') ?? stringField(row, 'display_title');
    const runNumber = numberField(row, 'run_number');
    return runNumber ? `${name ?? 'GitHub Actions'} #${runNumber}` : name;
  }
  return stringField(row, 'name') ?? stringField(row, 'title') ?? stringField(row, 'tag_name');
}

function stableTitleForItem(row: JsonObject): string | undefined {
  return stringField(row, 'name') ?? stringField(row, 'display_title') ?? stringField(row, 'title') ?? stringField(row, 'tag_name');
}

function safeGithubUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    parsed.search = '';
    parsed.hash = '';
    return parsed.hostname === 'github.com' || parsed.hostname === 'www.github.com' ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}
