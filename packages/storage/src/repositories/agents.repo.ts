import { asc, eq } from 'drizzle-orm';
import crypto from 'node:crypto';
import type {
  AgentConfig,
  AgentKind,
  AgentProfile,
  CreateAgentRequest,
  PermissionTier,
  ProviderType,
  UpdateAgentRequest,
} from '@weagent/shared';
import type { WeAgentDbHandle } from '../db.js';
import { agentProfiles } from '../schema.js';
import type { SecretStore } from '../secrets.js';

function safeParseConfig(raw: string): AgentConfig {
  try {
    return JSON.parse(raw) as AgentConfig;
  } catch {
    return {};
  }
}

export class AgentsRepository {
  constructor(
    private readonly handle: WeAgentDbHandle,
    private readonly secretStore: SecretStore,
  ) {}

  private mapRow(row: typeof agentProfiles.$inferSelect): AgentProfile {
    const config = safeParseConfig(row.configJson);
    const hasApiKey = config.secretRef
      ? this.secretStore.has(config.secretRef)
      : false;
    return {
      id: row.id,
      name: row.name,
      avatar: row.avatar,
      kind: row.kind as AgentKind,
      providerType: row.providerType as ProviderType,
      modelId: row.modelId,
      systemPrompt: row.systemPrompt,
      permissionTier: row.permissionTier as PermissionTier,
      handoffRequiresApproval: row.handoffRequiresApproval,
      config: {
        ...config,
        hasApiKey,
      },
      createdAt: row.createdAt,
    };
  }

  list(): AgentProfile[] {
    const rows = this.handle.db
      .select()
      .from(agentProfiles)
      .orderBy(asc(agentProfiles.createdAt))
      .all();
    return rows.map((r) => this.mapRow(r));
  }

  getById(id: string): AgentProfile | null {
    const row = this.handle.db
      .select()
      .from(agentProfiles)
      .where(eq(agentProfiles.id, id))
      .get();
    return row ? this.mapRow(row) : null;
  }

  getApiKey(agentId: string): string | null {
    const profile = this.getById(agentId);
    const ref = profile?.config.secretRef;
    if (!ref) return null;
    return this.secretStore.get(ref);
  }

  create(input: CreateAgentRequest & { id?: string }): AgentProfile {
    const id = input.id || `agent_${crypto.randomUUID().slice(0, 8)}`;
    const kind: AgentKind =
      input.kind ||
      (input.providerType === 'gemini' || input.providerType === 'openai_compat'
        ? 'chat'
        : 'agent');

    const storedConfig: AgentConfig = {
      authMode: input.config?.authMode,
      cliPath: input.config?.cliPath,
      baseURL: input.config?.baseURL,
      appName: input.config?.appName,
      appPath: input.config?.appPath,
      dshProfile: input.config?.dshProfile,
      dshPatchPath: input.config?.dshPatchPath,
      providerPreset: input.config?.providerPreset,
      temperature: input.config?.temperature,
      reasoningEffort: input.config?.reasoningEffort,
      allowSelfMountPlugins: input.config?.allowSelfMountPlugins,
      rolePresetId: input.config?.rolePresetId,
    };

    if (input.config?.apiKey && input.config.apiKey.trim()) {
      const secretRef = `agent:${id}:apiKey`;
      this.secretStore.set(secretRef, input.config.apiKey.trim());
      storedConfig.secretRef = secretRef;
    }

    const createdAt = Date.now();
    this.handle.db
      .insert(agentProfiles)
      .values({
        id,
        name: input.name.trim(),
        avatar: input.avatar || defaultAvatarForProvider(input.providerType),
        kind,
        providerType: input.providerType,
        modelId: input.modelId,
        systemPrompt: input.systemPrompt || '',
        permissionTier: input.permissionTier,
        handoffRequiresApproval: Boolean(input.handoffRequiresApproval),
        configJson: JSON.stringify(storedConfig),
        createdAt,
      })
      .run();

    return this.getById(id)!;
  }

  update(id: string, input: UpdateAgentRequest): AgentProfile | null {
    const existing = this.handle.db
      .select()
      .from(agentProfiles)
      .where(eq(agentProfiles.id, id))
      .get();
    if (!existing) return null;

    const currentConfig = safeParseConfig(existing.configJson);
    const nextConfig: AgentConfig = {
      authMode:
        input.config?.authMode !== undefined
          ? input.config.authMode
          : currentConfig.authMode,
      cliPath:
        input.config?.cliPath !== undefined
          ? input.config.cliPath
          : currentConfig.cliPath,
      baseURL:
        input.config?.baseURL !== undefined
          ? input.config.baseURL
          : currentConfig.baseURL,
      appName:
        input.config?.appName !== undefined
          ? input.config.appName
          : currentConfig.appName,
      appPath:
        input.config?.appPath !== undefined
          ? input.config.appPath
          : currentConfig.appPath,
      dshProfile:
        input.config?.dshProfile !== undefined
          ? input.config.dshProfile
          : currentConfig.dshProfile,
      dshPatchPath:
        input.config?.dshPatchPath !== undefined
          ? input.config.dshPatchPath
          : currentConfig.dshPatchPath,
      providerPreset:
        input.config?.providerPreset !== undefined
          ? input.config.providerPreset
          : currentConfig.providerPreset,
      temperature:
        input.config?.temperature !== undefined
          ? input.config.temperature
          : currentConfig.temperature,
      reasoningEffort:
        input.config?.reasoningEffort !== undefined
          ? input.config.reasoningEffort
          : currentConfig.reasoningEffort,
      allowSelfMountPlugins:
        input.config?.allowSelfMountPlugins !== undefined
          ? input.config.allowSelfMountPlugins
          : currentConfig.allowSelfMountPlugins,
      rolePresetId:
        input.config && 'rolePresetId' in input.config
          ? input.config.rolePresetId
          : currentConfig.rolePresetId,
      secretRef: currentConfig.secretRef,
    };

    if (input.config?.clearApiKey && currentConfig.secretRef) {
      this.secretStore.delete(currentConfig.secretRef);
      delete nextConfig.secretRef;
    } else if (input.config?.apiKey && input.config.apiKey.trim()) {
      const secretRef = currentConfig.secretRef || `agent:${id}:apiKey`;
      this.secretStore.set(secretRef, input.config.apiKey.trim());
      nextConfig.secretRef = secretRef;
    }

    this.handle.db
      .update(agentProfiles)
      .set({
        name: input.name !== undefined ? input.name.trim() : existing.name,
        avatar: input.avatar !== undefined ? input.avatar : existing.avatar,
        kind: input.kind !== undefined ? input.kind : existing.kind,
        providerType:
          input.providerType !== undefined
            ? input.providerType
            : existing.providerType,
        modelId: input.modelId !== undefined ? input.modelId : existing.modelId,
        systemPrompt:
          input.systemPrompt !== undefined
            ? input.systemPrompt
            : existing.systemPrompt,
        permissionTier:
          input.permissionTier !== undefined
            ? input.permissionTier
            : existing.permissionTier,
        handoffRequiresApproval:
          input.handoffRequiresApproval !== undefined
            ? input.handoffRequiresApproval
            : existing.handoffRequiresApproval,
        configJson: JSON.stringify(nextConfig),
      })
      .where(eq(agentProfiles.id, id))
      .run();

    return this.getById(id);
  }

  delete(id: string): boolean {
    const existing = this.getById(id);
    if (existing?.config.secretRef) {
      this.secretStore.delete(existing.config.secretRef);
    }
    const res = this.handle.db
      .delete(agentProfiles)
      .where(eq(agentProfiles.id, id))
      .run();
    return res.changes > 0;
  }
}

function defaultAvatarForProvider(provider: ProviderType): string {
  switch (provider) {
    case 'antigravity':
      return 'AG';
    case 'workbuddy':
      return 'WB';
    case 'deepseek_harness':
      return 'DS';
    case 'doubao_cli':
      return '豆';
    case 'gemini':
      return 'GM';
    case 'openai_compat':
      return 'OA';
    case 'codex':
      return 'CX';
    case 'claude':
      return 'CC';
    case 'desktop_bridge':
      return '桥';
  }
}
