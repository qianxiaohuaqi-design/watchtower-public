import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { mkdir, readFile, copyFile, writeFile, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export interface PersonaDraft {
  id: string;
  name: string;
  description?: string;
  soul?: string;
  agents?: string;
  user?: string;
  history?: PersonaRevision[];
  characterCardJson?: string;
  characterCardFileName?: string;
  characterCardSourceName?: string;
  sourceAgentId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PersonaRevision {
  revisionId: string;
  savedAt: string;
  name: string;
  description?: string;
  soul?: string;
  agents?: string;
  user?: string;
  characterCardSourceName?: string;
}

export interface PersonaFile {
  activePersonaId?: string;
  personas: PersonaDraft[];
}

export interface UpsertPersonaInput {
  id?: string;
  name: string;
  description?: string;
  soul?: string;
  agents?: string;
  user?: string;
  characterCardJson?: string;
  characterCardFileName?: string;
  characterCardSourceName?: string;
  sourceAgentId?: string;
}

export interface ImportCharacterCardInput {
  id?: string;
  cardJson: string;
  personaName?: string;
  fileName?: string;
}

export interface AgentPersonaFilesInput {
  agentId: string;
  name: string;
  description?: string;
  soul?: string;
  agents?: string;
  user?: string;
  confirmSync?: boolean;
}

export interface AgentCoreFilesInput {
  agentId: string;
  soul?: string;
  agents?: string;
  user?: string;
  confirmSync?: boolean;
}

export interface OpenClawAgentSummary {
  id: string;
  name: string;
  workspaceDir: string;
  hasSoul: boolean;
  hasAgents: boolean;
  hasUser: boolean;
}

export type PersonaFiles = Record<'SOUL.md' | 'AGENTS.md' | 'USER.md', string | undefined>;
export type PersonaFileName = keyof PersonaFiles;

export interface PersonaFileDiffPreview {
  fileName: PersonaFileName;
  path: string;
  action: 'create' | 'update' | 'unchanged';
  changed: boolean;
  previousChars: number;
  nextChars: number;
  addedLines: number;
  removedLines: number;
  previewLines: string[];
}

export interface PersonaStoreOptions {
  dataDir: string;
  now?: () => Date;
  openClawWorkspaceDir?: string;
  allowOpenClawSync?: boolean;
}

const MAX_CHARACTER_CARD_JSON_CHARS = 10_000_000;
const MAX_CHARACTER_CARD_FIELD_CHARS = 50_000;
const CHARACTER_BOOK_ENTRY_LIMIT = 20;
const MAX_PERSONA_HISTORY = 20;

export class PersonaStore {
  private readonly filePath: string;
  private readonly now: () => Date;
  private readonly openClawWorkspaceDir: string;
  private readonly allowOpenClawSync: boolean;

  constructor(options: PersonaStoreOptions) {
    this.filePath = resolve(options.dataDir, 'personas.json');
    this.now = options.now ?? (() => new Date());
    this.openClawWorkspaceDir = resolve(options.openClawWorkspaceDir ?? defaultOpenClawWorkspaceDir());
    this.allowOpenClawSync = options.allowOpenClawSync === true;
  }

  async list(): Promise<PersonaFile & { openClawSoul?: string; openClawSoulPath?: string; openClawWorkspaceDir: string; openClawAgentId: string }> {
    const file = await this.load();
    const openClawSoulPath = join(this.openClawWorkspaceDir, 'SOUL.md');
    const openClawSoul = existsSync(openClawSoulPath) ? await readFile(openClawSoulPath, 'utf8') : undefined;
    return {
      ...file,
      openClawSoul,
      openClawSoulPath: openClawSoul ? openClawSoulPath : undefined,
      openClawWorkspaceDir: this.openClawWorkspaceDir,
      openClawAgentId: this.openClawWorkspaceDir.split(/[\\/]/).filter(Boolean).pop() || 'wechat-lite',
    };
  }

  async listAgents(): Promise<{ agents: OpenClawAgentSummary[]; defaultAgentId?: string }> {
    const rootDir = dirname(this.openClawWorkspaceDir);
    const agentIds = new Set<string>();
    if (basename(rootDir) === 'workspaces') {
      try {
        const entries = await readdir(rootDir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory() && isSafeAgentId(entry.name)) agentIds.add(entry.name);
        }
      } catch {
        // Missing OpenClaw workspaces are allowed in fresh installs and tests.
      }
    }

    const defaultAgentId = agentIdFromWorkspace(this.openClawWorkspaceDir);
    if (defaultAgentId) agentIds.add(defaultAgentId);

    const agents = await Promise.all([...agentIds].sort().map(async (id) => {
      const workspaceDir = resolve(rootDir, id);
      return {
        id,
        name: id,
        workspaceDir,
        hasSoul: existsSync(join(workspaceDir, 'SOUL.md')),
        hasAgents: existsSync(join(workspaceDir, 'AGENTS.md')),
        hasUser: existsSync(join(workspaceDir, 'USER.md')),
      };
    }));
    return { agents, defaultAgentId };
  }

  async readAgentFiles(agentId: string): Promise<{ agent: OpenClawAgentSummary; files: PersonaFiles }> {
    const agent = await this.requireAgent(agentId);
    return {
      agent,
      files: {
        'SOUL.md': await readOptionalText(join(agent.workspaceDir, 'SOUL.md')),
        'AGENTS.md': await readOptionalText(join(agent.workspaceDir, 'AGENTS.md')),
        'USER.md': await readOptionalText(join(agent.workspaceDir, 'USER.md')),
      },
    };
  }

  async upsert(input: UpsertPersonaInput): Promise<{ persona: PersonaDraft; created: boolean }> {
    const name = normalizeName(input.name);
    const soul = normalizeCoreFile(input.soul, 'persona SOUL.md');
    const description = normalizeOptionalText(input.description);
    const agents = normalizeCoreFile(input.agents, 'persona AGENTS.md');
    const user = normalizeCoreFile(input.user, 'persona USER.md');
    const characterCardJson = normalizeCharacterCardJsonForStorage(input.characterCardJson);
    const characterCardFileName = normalizeOptionalText(input.characterCardFileName, undefined, 240);
    const characterCardSourceName = normalizeOptionalText(input.characterCardSourceName, undefined, 240);
    const sourceAgentId = normalizeOptionalAgentId(input.sourceAgentId);
    ensureAnyPersonaFile({ soul, agents, user });
    const file = await this.load();
    const now = this.now().toISOString();
    const id = input.id ? normalizeId(input.id) : idFromName(name);
    const index = file.personas.findIndex((persona) => persona.id === id);
    const existing = file.personas[index];
    const persona: PersonaDraft = {
      id,
      name,
      description,
      soul,
      agents,
      user,
      ...(existing ? { history: appendPersonaRevision(existing.history, snapshotPersonaRevision(existing, now)) } : {}),
      ...(characterCardJson ? { characterCardJson } : {}),
      ...(characterCardFileName ? { characterCardFileName } : {}),
      ...(characterCardSourceName ? { characterCardSourceName } : {}),
      ...(sourceAgentId ? { sourceAgentId } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    if (existing) file.personas[index] = persona;
    else file.personas.push(persona);

    if (!file.activePersonaId) file.activePersonaId = id;
    await this.save(file);
    return { persona, created: !existing };
  }

  async history(id: string): Promise<{ persona: PersonaDraft; history: PersonaRevision[] }> {
    const normalizedId = normalizeId(id);
    const file = await this.load();
    const persona = file.personas.find((item) => item.id === normalizedId);
    if (!persona) throw new Error(`Persona not found: ${normalizedId}`);
    return { persona, history: [...(persona.history ?? [])].reverse() };
  }

  async rollback(id: string, revisionId: string, confirmRollback: boolean): Promise<{ persona: PersonaDraft; restoredRevisionId: string }> {
    if (confirmRollback !== true) throw new Error('confirmRollback must be true');
    const normalizedId = normalizeId(id);
    const normalizedRevisionId = normalizeId(revisionId);
    const file = await this.load();
    const index = file.personas.findIndex((item) => item.id === normalizedId);
    const existing = file.personas[index];
    if (!existing) throw new Error(`Persona not found: ${normalizedId}`);
    const revision = (existing.history ?? []).find((item) => item.revisionId === normalizedRevisionId);
    if (!revision) throw new Error(`Persona revision not found: ${normalizedRevisionId}`);
    const now = this.now().toISOString();
    const persona: PersonaDraft = {
      ...existing,
      name: revision.name,
      description: revision.description,
      soul: revision.soul,
      agents: revision.agents,
      user: revision.user,
      characterCardSourceName: revision.characterCardSourceName ?? existing.characterCardSourceName,
      updatedAt: now,
      history: appendPersonaRevision(existing.history, snapshotPersonaRevision(existing, now)),
    };
    file.personas[index] = persona;
    await this.save(file);
    return { persona, restoredRevisionId: revision.revisionId };
  }

  async importCharacterCard(input: ImportCharacterCardInput): Promise<{ persona: PersonaDraft; created: boolean; sourceName: string }> {
    const card = parseCharacterCard(input.cardJson);
    const upserted = await this.upsert({
      id: input.id,
      name: card.name,
      soul: renderCharacterCardSoul(card, input.personaName),
      characterCardJson: input.cardJson,
      characterCardFileName: input.fileName,
      characterCardSourceName: card.name,
    });
    return { ...upserted, sourceName: card.name };
  }

  renderCharacterCard(input: ImportCharacterCardInput): { name: string; description?: string; soul: string; sourceName: string; cardJson: string; fileName?: string } {
    const card = parseCharacterCard(input.cardJson);
    return {
      name: card.name,
      soul: renderCharacterCardSoul(card, input.personaName),
      sourceName: card.name,
      cardJson: input.cardJson,
      fileName: normalizeOptionalText(input.fileName, undefined, 240),
    };
  }

  async activate(id: string): Promise<{ activePersonaId: string; persona: PersonaDraft }> {
    const normalizedId = normalizeId(id);
    const file = await this.load();
    const persona = file.personas.find((item) => item.id === normalizedId);
    if (!persona) throw new Error(`Persona not found: ${normalizedId}`);
    file.activePersonaId = normalizedId;
    await this.save(file);
    return { activePersonaId: normalizedId, persona };
  }

  async exportSoul(id?: string): Promise<{ persona: PersonaDraft; soul: string }> {
    const { persona } = await this.exportFiles(id);
    return { persona, soul: persona.soul || '' };
  }

  async exportFiles(id?: string): Promise<{ persona: PersonaDraft; files: PersonaFiles }> {
    const file = await this.load();
    const targetId = id ? normalizeId(id) : file.activePersonaId;
    if (!targetId) throw new Error('No active persona');
    const persona = file.personas.find((item) => item.id === targetId);
    if (!persona) throw new Error(`Persona not found: ${targetId}`);
    return {
      persona,
      files: {
        'SOUL.md': persona.soul,
        'AGENTS.md': persona.agents,
        'USER.md': persona.user,
      },
    };
  }

  async syncOpenClawSoul(id: string, confirmSync: boolean): Promise<{ persona: PersonaDraft; soulPath: string; backupPath?: string; synced: boolean }> {
    if (!this.allowOpenClawSync) throw new Error('OpenClaw persona sync is disabled');
    if (confirmSync !== true) throw new Error('confirmSync must be true');
    const { persona, soul } = await this.exportSoul(id);
    const soulPath = join(this.openClawWorkspaceDir, 'SOUL.md');
    await mkdir(dirname(soulPath), { recursive: true });
    const backupPath = existsSync(soulPath) ? backupPathFor(soulPath, this.now) : undefined;
    if (backupPath) await copyFile(soulPath, backupPath);
    await writeFile(soulPath, `${soul.trim()}\n`, 'utf8');
    return { persona, soulPath, backupPath, synced: true };
  }

  async syncOpenClawFiles(id: string, confirmSync: boolean): Promise<{ persona: PersonaDraft; files: Array<{ fileName: string; path: string; backupPath?: string }>; synced: boolean }> {
    if (!this.allowOpenClawSync) throw new Error('OpenClaw persona sync is disabled');
    if (confirmSync !== true) throw new Error('confirmSync must be true');
    const { persona, files } = await this.exportFiles(id);
    const syncedFiles = await writePersonaFiles(this.openClawWorkspaceDir, files, this.now, false);
    return { persona, files: syncedFiles, synced: syncedFiles.length > 0 };
  }

  async applyToAgent(id: string, agentId: string, confirmSync: boolean, selectedFiles?: string[]): Promise<{ persona: PersonaDraft; agent: OpenClawAgentSummary; files: Array<{ fileName: string; path: string; backupPath?: string }>; synced: boolean }> {
    if (!this.allowOpenClawSync) throw new Error('OpenClaw persona sync is disabled');
    if (confirmSync !== true) throw new Error('confirmSync must be true');
    const agent = await this.requireAgent(agentId);
    const { persona, files } = await this.exportFiles(id);
    const syncedFiles = await writePersonaFiles(agent.workspaceDir, filterPersonaFiles(files, selectedFiles), this.now, false);
    return { persona, agent, files: syncedFiles, synced: syncedFiles.length > 0 };
  }

  async previewApplyToAgent(id: string, agentId: string, selectedFiles?: string[]): Promise<{ persona: PersonaDraft; agent: OpenClawAgentSummary; files: PersonaFileDiffPreview[] }> {
    const agent = await this.requireAgent(agentId);
    const { persona, files } = await this.exportFiles(id);
    return {
      persona,
      agent,
      files: await previewPersonaFileDiffs(agent.workspaceDir, filterPersonaFiles(files, selectedFiles), false),
    };
  }

  async saveAgentFiles(input: AgentPersonaFilesInput): Promise<{ persona: PersonaDraft; created: boolean; agent: OpenClawAgentSummary; files: Array<{ fileName: string; path: string; backupPath?: string }>; synced: boolean }> {
    if (!this.allowOpenClawSync) throw new Error('OpenClaw persona sync is disabled');
    if (input.confirmSync !== true) throw new Error('confirmSync must be true');
    const agent = await this.requireAgent(input.agentId);
    const files: PersonaFiles = {
      'SOUL.md': normalizeExplicitCoreFile(input.soul, 'SOUL.md'),
      'AGENTS.md': normalizeExplicitCoreFile(input.agents, 'AGENTS.md'),
      'USER.md': normalizeExplicitCoreFile(input.user, 'USER.md'),
    };
    const syncedFiles = await writePersonaFiles(agent.workspaceDir, files, this.now, true);
    const upserted = await this.upsert({
      name: input.name,
      description: input.description,
      soul: files['SOUL.md'],
      agents: files['AGENTS.md'],
      user: files['USER.md'],
      sourceAgentId: input.agentId,
    });
    return { ...upserted, agent, files: syncedFiles, synced: syncedFiles.length > 0 };
  }

  async writeAgentFiles(input: AgentCoreFilesInput): Promise<{ agent: OpenClawAgentSummary; files: Array<{ fileName: string; path: string; backupPath?: string }>; synced: boolean }> {
    if (!this.allowOpenClawSync) throw new Error('OpenClaw persona sync is disabled');
    if (input.confirmSync !== true) throw new Error('confirmSync must be true');
    const agent = await this.requireAgent(input.agentId);
    const files: PersonaFiles = {
      'SOUL.md': normalizeExplicitCoreFile(input.soul, 'SOUL.md'),
      'AGENTS.md': normalizeExplicitCoreFile(input.agents, 'AGENTS.md'),
      'USER.md': normalizeExplicitCoreFile(input.user, 'USER.md'),
    };
    const syncedFiles = await writePersonaFiles(agent.workspaceDir, files, this.now, true);
    return { agent, files: syncedFiles, synced: syncedFiles.length > 0 };
  }

  async previewWriteAgentFiles(input: AgentCoreFilesInput): Promise<{ agent: OpenClawAgentSummary; files: PersonaFileDiffPreview[] }> {
    const agent = await this.requireAgent(input.agentId);
    const files: PersonaFiles = {
      'SOUL.md': normalizeExplicitCoreFile(input.soul, 'SOUL.md'),
      'AGENTS.md': normalizeExplicitCoreFile(input.agents, 'AGENTS.md'),
      'USER.md': normalizeExplicitCoreFile(input.user, 'USER.md'),
    };
    return { agent, files: await previewPersonaFileDiffs(agent.workspaceDir, files, true) };
  }

  async delete(id: string): Promise<{ deleted: boolean; personaId: string }> {
    const normalizedId = normalizeId(id);
    const file = await this.load();
    const before = file.personas.length;
    file.personas = file.personas.filter((persona) => persona.id !== normalizedId);
    if (file.personas.length === before) throw new Error(`Persona not found: ${normalizedId}`);
    if (file.activePersonaId === normalizedId) file.activePersonaId = file.personas[0]?.id;
    await this.save(file);
    return { deleted: true, personaId: normalizedId };
  }

  private async requireAgent(agentId: string): Promise<OpenClawAgentSummary> {
    const normalizedId = normalizeAgentId(agentId);
    const { agents } = await this.listAgents();
    const agent = agents.find((item) => item.id === normalizedId);
    if (!agent) throw new Error(`OpenClaw agent not found: ${normalizedId}`);
    return agent;
  }

  private async load(): Promise<PersonaFile> {
    if (!existsSync(this.filePath)) return { personas: [] };
    const raw = await readFile(this.filePath, 'utf8');
    const parsed = JSON.parse(raw) as PersonaFile;
    return {
      activePersonaId: parsed.activePersonaId,
      personas: Array.isArray(parsed.personas)
        ? parsed.personas.map((persona) => ({
          ...persona,
          history: normalizePersonaHistory(persona.history),
          ...(normalizeCharacterCardJsonForStorage(persona.characterCardJson) ? { characterCardJson: normalizeCharacterCardJsonForStorage(persona.characterCardJson) } : {}),
          ...(normalizeOptionalText(persona.characterCardFileName, undefined, 240) ? { characterCardFileName: normalizeOptionalText(persona.characterCardFileName, undefined, 240) } : {}),
          ...(normalizeOptionalText(persona.characterCardSourceName, undefined, 240) ? { characterCardSourceName: normalizeOptionalText(persona.characterCardSourceName, undefined, 240) } : {}),
          ...(normalizeOptionalAgentId(persona.sourceAgentId) ? { sourceAgentId: normalizeOptionalAgentId(persona.sourceAgentId) } : {}),
        }))
        : [],
    };
  }

  private async save(file: PersonaFile): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, `${JSON.stringify(file, null, 2)}\n`, 'utf8');
  }
}

function defaultOpenClawWorkspaceDir(): string {
  return join(homedir(), '.openclaw', 'workspaces', 'wechat-lite');
}

function agentIdFromWorkspace(workspaceDir: string): string | undefined {
  const id = workspaceDir.split(/[\\/]/).filter(Boolean).pop();
  return id && isSafeAgentId(id) ? id : undefined;
}

function isSafeAgentId(value: string): boolean {
  return /^[a-zA-Z0-9._-]+$/.test(value) && value !== '.' && value !== '..';
}

function normalizeAgentId(value: string): string {
  const text = value.trim();
  if (!isSafeAgentId(text)) throw new Error('OpenClaw agent id is invalid');
  return text;
}

function normalizeOptionalAgentId(value?: string): string | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (!isSafeAgentId(text)) throw new Error('OpenClaw agent id is invalid');
  return text;
}

function normalizeId(value: string): string {
  const text = value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!text) throw new Error('persona id is required');
  if (text.length > 80) throw new Error('persona id must be at most 80 characters');
  return text;
}

function idFromName(name: string): string {
  const asciiSlug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  if (asciiSlug) return normalizeId(asciiSlug);
  return `persona-${createHash('sha1').update(name).digest('hex').slice(0, 10)}`;
}

function normalizeName(value: string): string {
  const text = value.trim();
  if (!text) throw new Error('persona name is required');
  if (text.length > 80) throw new Error('persona name must be at most 80 characters');
  return text;
}

function normalizeCoreFile(value: string | undefined, name: string): string | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (text.length > 200_000) throw new Error(`${name} must be at most 200000 characters`);
  return text;
}

function normalizeExplicitCoreFile(value: string | undefined, name: string): string {
  const text = value?.trim() || '';
  if (text.length > 200_000) throw new Error(`${name} must be at most 200000 characters`);
  return text;
}

function ensureAnyPersonaFile(files: { soul?: string; agents?: string; user?: string }): void {
  if (!files.soul && !files.agents && !files.user) {
    throw new Error('At least one persona file must be provided');
  }
}

function filterPersonaFiles(files: PersonaFiles, selectedFiles?: string[]): PersonaFiles {
  if (!selectedFiles) return files;
  const allowed = normalizePersonaFileSelection(selectedFiles);
  return {
    'SOUL.md': allowed.includes('SOUL.md') ? files['SOUL.md'] : undefined,
    'AGENTS.md': allowed.includes('AGENTS.md') ? files['AGENTS.md'] : undefined,
    'USER.md': allowed.includes('USER.md') ? files['USER.md'] : undefined,
  };
}

function normalizePersonaFileSelection(values: string[]): PersonaFileName[] {
  if (!Array.isArray(values) || !values.length) throw new Error('files must include at least one persona file');
  const allowed = new Set<PersonaFileName>(['SOUL.md', 'AGENTS.md', 'USER.md']);
  const normalized: PersonaFileName[] = [];
  for (const value of values) {
    if (!allowed.has(value as PersonaFileName)) throw new Error(`Unsupported persona file: ${value}`);
    const fileName = value as PersonaFileName;
    if (!normalized.includes(fileName)) normalized.push(fileName);
  }
  return normalized;
}

async function readOptionalText(path: string): Promise<string | undefined> {
  return existsSync(path) ? await readFile(path, 'utf8') : undefined;
}

async function writePersonaFiles(
  workspaceDir: string,
  files: PersonaFiles,
  now: () => Date,
  writeEmptyFiles: boolean,
): Promise<Array<{ fileName: string; path: string; backupPath?: string }>> {
  const syncedFiles: Array<{ fileName: string; path: string; backupPath?: string }> = [];
  await mkdir(workspaceDir, { recursive: true });
  for (const [fileName, content] of Object.entries(files)) {
    if (!writeEmptyFiles && !content?.trim()) continue;
    const path = join(workspaceDir, fileName);
    const backupPath = existsSync(path) ? backupPathFor(path, now) : undefined;
    if (backupPath) await copyFile(path, backupPath);
    await writeFile(path, `${(content || '').trim()}\n`, 'utf8');
    syncedFiles.push({ fileName, path, backupPath });
  }
  return syncedFiles;
}

async function previewPersonaFileDiffs(
  workspaceDir: string,
  files: PersonaFiles,
  writeEmptyFiles: boolean,
): Promise<PersonaFileDiffPreview[]> {
  const previews: PersonaFileDiffPreview[] = [];
  for (const [fileName, content] of Object.entries(files) as Array<[PersonaFileName, string | undefined]>) {
    if (!writeEmptyFiles && !content?.trim()) continue;
    const path = join(workspaceDir, fileName);
    const previous = await readOptionalText(path) ?? '';
    const next = `${(content || '').trim()}\n`;
    const changed = previous !== next;
    previews.push({
      fileName,
      path,
      action: !existsSync(path) ? 'create' : changed ? 'update' : 'unchanged',
      changed,
      previousChars: previous.length,
      nextChars: next.length,
      ...summarizeLineDiff(previous, next),
    });
  }
  return previews;
}

function summarizeLineDiff(previous: string, next: string): { addedLines: number; removedLines: number; previewLines: string[] } {
  if (previous === next) return { addedLines: 0, removedLines: 0, previewLines: [] };
  const before = previous.split(/\r?\n/);
  const after = next.split(/\r?\n/);
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix + prefix < before.length
    && suffix + prefix < after.length
    && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) suffix += 1;
  const removed = before.slice(prefix, before.length - suffix);
  const added = after.slice(prefix, after.length - suffix);
  return {
    addedLines: added.filter((line) => line.length > 0).length,
    removedLines: removed.filter((line) => line.length > 0).length,
    previewLines: [
      ...removed.slice(0, 8).map((line) => `- ${line}`),
      ...added.slice(0, 8).map((line) => `+ ${line}`),
    ],
  };
}

function snapshotPersonaRevision(persona: PersonaDraft, savedAt: string): PersonaRevision {
  const material = [
    persona.id,
    savedAt,
    persona.name,
    persona.description ?? '',
    persona.soul ?? '',
    persona.agents ?? '',
    persona.user ?? '',
  ].join('\n');
  return {
    revisionId: `rev-${createHash('sha1').update(material).digest('hex').slice(0, 12)}`,
    savedAt,
    name: persona.name,
    description: persona.description,
    soul: persona.soul,
    agents: persona.agents,
    user: persona.user,
    characterCardSourceName: persona.characterCardSourceName,
  };
}

function appendPersonaRevision(history: PersonaRevision[] | undefined, revision: PersonaRevision): PersonaRevision[] {
  return [...(history ?? []), revision].slice(-MAX_PERSONA_HISTORY);
}

function normalizePersonaHistory(value: unknown): PersonaRevision[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const revision = item as Partial<PersonaRevision>;
    const revisionId = typeof revision.revisionId === 'string' ? revision.revisionId.trim() : '';
    const savedAt = typeof revision.savedAt === 'string' ? revision.savedAt.trim() : '';
    const name = typeof revision.name === 'string' ? revision.name.trim() : '';
    if (!revisionId || !savedAt || !name) return [];
    return [{
      revisionId,
      savedAt,
      name: name.slice(0, 80),
      description: normalizeOptionalText(revision.description),
      soul: normalizeCoreFile(revision.soul, 'persona history SOUL.md'),
      agents: normalizeCoreFile(revision.agents, 'persona history AGENTS.md'),
      user: normalizeCoreFile(revision.user, 'persona history USER.md'),
      characterCardSourceName: normalizeOptionalText(revision.characterCardSourceName, undefined, 240),
    }];
  }).slice(-MAX_PERSONA_HISTORY);
}

function normalizeOptionalText(value?: string): string | undefined;
function normalizeOptionalText(value: string | undefined, name: string | undefined, maxChars: number): string | undefined;
function normalizeOptionalText(value?: string, name = 'persona description', maxChars = 500): string | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (text.length > maxChars) throw new Error(`${name ?? 'text'} must be at most ${maxChars} characters`);
  return text;
}

function normalizeCharacterCardJsonForStorage(value?: string): string | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (text.length > MAX_CHARACTER_CARD_JSON_CHARS) throw new Error('character card JSON must be at most 10000000 characters');
  return text;
}

interface CharacterCard {
  name: string;
  description?: string;
  personality?: string;
  scenario?: string;
  firstMessage?: string;
  messageExample?: string;
  creatorNotes?: string;
  systemPrompt?: string;
  postHistoryInstructions?: string;
  alternateGreetings?: string[];
  creator?: string;
  characterVersion?: string;
  tags?: string[];
  characterBook?: CharacterBook;
}

interface CharacterBook {
  name?: string;
  description?: string;
  entries: CharacterBookEntry[];
}

interface CharacterBookEntry {
  keys?: string[];
  content?: string;
  comment?: string;
  enabled?: boolean;
}

function parseCharacterCardJson(cardJson: string): unknown {
  const raw = cardJson.trim();
  if (!raw) throw new Error('character card JSON is required');
  if (raw.length > MAX_CHARACTER_CARD_JSON_CHARS) throw new Error('character card JSON must be at most 10000000 characters');

  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('character card must be valid JSON');
  }
}

function parseCharacterCard(cardJson: string): CharacterCard {
  const parsed = parseCharacterCardJson(cardJson);
  if (!parsed || typeof parsed !== 'object') throw new Error('character card must be a JSON object');

  const root = parsed as Record<string, unknown>;
  const data = root.data && typeof root.data === 'object' ? root.data as Record<string, unknown> : root;
  const name = stringField(data, 'name') ?? stringField(root, 'name');
  if (!name) throw new Error('character card name is required');

  return {
    name: normalizeName(name),
    description: normalizeLongOptionalText(stringField(data, 'description') ?? stringField(root, 'description'), 'description'),
    personality: normalizeLongOptionalText(stringField(data, 'personality') ?? stringField(root, 'personality'), 'personality'),
    scenario: normalizeLongOptionalText(stringField(data, 'scenario') ?? stringField(root, 'scenario'), 'scenario'),
    firstMessage: normalizeLongOptionalText(stringField(data, 'first_mes') ?? stringField(root, 'first_mes') ?? stringField(data, 'firstMessage'), 'first_mes'),
    messageExample: normalizeLongOptionalText(stringField(data, 'mes_example') ?? stringField(root, 'mes_example') ?? stringField(data, 'messageExample'), 'mes_example'),
    creatorNotes: normalizeLongOptionalText(stringField(data, 'creator_notes') ?? stringField(root, 'creator_notes'), 'creator_notes'),
    systemPrompt: normalizeLongOptionalText(stringField(data, 'system_prompt') ?? stringField(root, 'system_prompt'), 'system_prompt'),
    postHistoryInstructions: normalizeLongOptionalText(stringField(data, 'post_history_instructions') ?? stringField(root, 'post_history_instructions'), 'post_history_instructions'),
    alternateGreetings: normalizeStringArray(arrayField(data, 'alternate_greetings') ?? arrayField(root, 'alternate_greetings'), 'alternate_greetings'),
    creator: normalizeLongOptionalText(stringField(data, 'creator') ?? stringField(root, 'creator'), 'creator'),
    characterVersion: normalizeLongOptionalText(stringField(data, 'character_version') ?? stringField(root, 'character_version'), 'character_version'),
    tags: normalizeStringArray(arrayField(data, 'tags') ?? arrayField(root, 'tags'), 'tags'),
    characterBook: normalizeCharacterBook(objectField(data, 'character_book') ?? objectField(root, 'character_book')),
  };
}

function renderCharacterCardSoul(card: CharacterCard, personaName?: string): string {
  const titleName = personaName?.trim();
  const title = titleName ? `# SOUL.md - ${titleName}` : '# SOUL.md';
  const sections: Array<{ heading: string; body?: string }> = [
    { heading: title, body: `角色名：${card.name}` },
    { heading: '## 角色简介', body: card.description },
    { heading: '## 性格与说话方式', body: card.personality },
    { heading: '## 场景设定', body: card.scenario },
    { heading: '## 系统提示', body: card.systemPrompt },
    { heading: '## 对话后的长期指令', body: card.postHistoryInstructions },
    { heading: '## 开场白参考', body: card.firstMessage },
    { heading: '## 备用开场白', body: card.alternateGreetings?.map((item, index) => `${index + 1}. ${item}`).join('\n\n') },
    { heading: '## 示例对话参考', body: card.messageExample },
    { heading: '## 作者备注', body: card.creatorNotes },
    { heading: '## 角色卡元数据', body: renderCharacterCardMetadata(card) },
    { heading: '## 角色书 / Lorebook', body: renderCharacterBook(card.characterBook) },
  ];
  return sections
    .filter((section) => Boolean(section.body))
    .map((section) => `${section.heading}\n\n${section.body}`)
    .join('\n\n')
    .trim();
}

function stringField(object: Record<string, unknown>, key: string): string | undefined {
  const value = object[key];
  return typeof value === 'string' ? value : undefined;
}

function arrayField(object: Record<string, unknown>, key: string): unknown[] | undefined {
  const value = object[key];
  return Array.isArray(value) ? value : undefined;
}

function objectField(object: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const value = object[key];
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function normalizeStringArray(value: unknown[] | undefined, name: string): string[] | undefined {
  const items = (value ?? [])
    .map((item) => typeof item === 'string' ? item.trim() : '')
    .filter(Boolean);
  const text = items.join('\n');
  if (text.length > MAX_CHARACTER_CARD_FIELD_CHARS) throw new Error(`${name} must be at most 50000 characters`);
  return items.length ? items : undefined;
}

function normalizeCharacterBook(value: Record<string, unknown> | undefined): CharacterBook | undefined {
  if (!value) return undefined;
  const entries = (arrayField(value, 'entries') ?? [])
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry))
    .map((entry) => ({
      keys: normalizeStringArray(arrayField(entry, 'keys'), 'character_book.keys'),
      content: normalizeLongOptionalText(stringField(entry, 'content'), 'character_book.content'),
      comment: normalizeLongOptionalText(stringField(entry, 'comment') ?? stringField(entry, 'name'), 'character_book.comment'),
      enabled: typeof entry.enabled === 'boolean' ? entry.enabled : undefined,
    }))
    .filter((entry) => entry.content);
  return {
    name: normalizeLongOptionalText(stringField(value, 'name'), 'character_book.name'),
    description: normalizeLongOptionalText(stringField(value, 'description'), 'character_book.description'),
    entries,
  };
}

function renderCharacterCardMetadata(card: CharacterCard): string | undefined {
  const lines = [
    card.creator ? `作者：${card.creator}` : '',
    card.characterVersion ? `版本：${card.characterVersion}` : '',
    card.tags?.length ? `标签：${card.tags.join('、')}` : '',
  ].filter(Boolean);
  return lines.length ? lines.join('\n') : undefined;
}

function renderCharacterBook(book?: CharacterBook): string | undefined {
  if (!book || (!book.name && !book.description && book.entries.length === 0)) return undefined;
  const lines = [
    book.name ? `名称：${book.name}` : '',
    book.description ? `说明：${book.description}` : '',
    ...book.entries.slice(0, CHARACTER_BOOK_ENTRY_LIMIT).map((entry, index) => [
      `### 条目 ${index + 1}${entry.enabled === false ? '（停用）' : ''}`,
      entry.comment ? `备注：${entry.comment}` : '',
      entry.keys?.length ? `触发词：${entry.keys.join('、')}` : '',
      entry.content || '',
    ].filter(Boolean).join('\n')),
    book.entries.length > CHARACTER_BOOK_ENTRY_LIMIT ? `\n其余 ${book.entries.length - CHARACTER_BOOK_ENTRY_LIMIT} 个角色书条目未展开。` : '',
  ].filter(Boolean);
  return lines.join('\n\n');
}

function normalizeLongOptionalText(value: string | undefined, name: string): string | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (text.length > MAX_CHARACTER_CARD_FIELD_CHARS) throw new Error(`${name} must be at most 50000 characters`);
  return text;
}

function backupPathFor(filePath: string, now: () => Date): string {
  const stamp = now().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `${filePath}.backup-${stamp}`;
}
