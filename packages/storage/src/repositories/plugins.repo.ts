import { and, asc, eq } from 'drizzle-orm';
import crypto from 'node:crypto';
import type {
  AgentPluginBinding,
  CreatePluginRequest,
  PluginKind,
  PluginManifest,
  PluginRecord,
  PluginScope,
  PluginSourceType,
  PluginTrustPolicy,
  UpdatePluginRequest,
} from '@weagent/shared';
import type { WeAgentDbHandle } from '../db.js';
import { agentPluginBindings, plugins } from '../schema.js';
import type { SecretStore } from '../secrets.js';

function safeParseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class PluginsRepository {
  constructor(
    private readonly handle: WeAgentDbHandle,
    private readonly secretStore: SecretStore,
  ) {}

  private mapPlugin(row: typeof plugins.$inferSelect): PluginRecord {
    return {
      id: row.id,
      name: row.name,
      version: row.version,
      scope: row.scope as PluginScope,
      kind: row.kind as PluginKind,
      sourceType: row.sourceType as PluginSourceType,
      sourceUri: row.sourceUri,
      manifest: safeParseJson<PluginManifest>(row.manifestJson, {}),
      enabled: row.enabled,
      secretRefs: safeParseJson<Record<string, string>>(row.secretRefsJson, {}),
      createdAt: row.createdAt,
    };
  }

  list(): PluginRecord[] {
    const rows = this.handle.db
      .select()
      .from(plugins)
      .orderBy(asc(plugins.createdAt))
      .all();
    return rows.map((r) => this.mapPlugin(r));
  }

  getById(id: string): PluginRecord | null {
    const row = this.handle.db
      .select()
      .from(plugins)
      .where(eq(plugins.id, id))
      .get();
    return row ? this.mapPlugin(row) : null;
  }

  findByNameAndKind(name: string, kind: PluginKind): PluginRecord | null {
    const row = this.handle.db
      .select()
      .from(plugins)
      .where(and(eq(plugins.name, name), eq(plugins.kind, kind)))
      .get();
    return row ? this.mapPlugin(row) : null;
  }

  create(input: CreatePluginRequest & { id?: string }): PluginRecord {
    const id = input.id || `plg_${crypto.randomUUID().slice(0, 8)}`;
    const secretRefs: Record<string, string> = {};
    if (input.secrets) {
      for (const [key, val] of Object.entries(input.secrets)) {
        if (val) {
          const ref = `plugin:${id}:${key}`;
          this.secretStore.set(ref, val);
          secretRefs[key] = ref;
        }
      }
    }

    this.handle.db
      .insert(plugins)
      .values({
        id,
        name: input.name.trim(),
        version: input.version || '1.0.0',
        scope: input.scope || 'agent_capability',
        kind: input.kind,
        sourceType: input.sourceType || 'json_form',
        sourceUri: input.sourceUri || '',
        manifestJson: JSON.stringify(input.manifest),
        enabled: input.enabled ?? true,
        secretRefsJson: JSON.stringify(secretRefs),
        createdAt: Date.now(),
      })
      .run();

    return this.getById(id)!;
  }

  upsertByNameAndKind(
    input: CreatePluginRequest,
  ): { plugin: PluginRecord; action: 'imported' | 'updated' } {
    const existing = this.findByNameAndKind(input.name.trim(), input.kind);
    if (existing) {
      this.handle.db
        .update(plugins)
        .set({
          version: input.version || existing.version,
          sourceType: input.sourceType || existing.sourceType,
          sourceUri: input.sourceUri ?? existing.sourceUri,
          manifestJson: JSON.stringify(input.manifest),
        })
        .where(eq(plugins.id, existing.id))
        .run();
      return { plugin: this.getById(existing.id)!, action: 'updated' };
    }
    return { plugin: this.create(input), action: 'imported' };
  }

  update(id: string, input: UpdatePluginRequest): PluginRecord | null {
    const existing = this.getById(id);
    if (!existing) return null;

    this.handle.db
      .update(plugins)
      .set({
        name: input.name !== undefined ? input.name.trim() : existing.name,
        enabled: input.enabled !== undefined ? input.enabled : existing.enabled,
        manifestJson:
          input.manifest !== undefined
            ? JSON.stringify(input.manifest)
            : JSON.stringify(existing.manifest),
      })
      .where(eq(plugins.id, id))
      .run();

    return this.getById(id);
  }

  delete(id: string): boolean {
    const existing = this.getById(id);
    if (existing) {
      for (const ref of Object.values(existing.secretRefs)) {
        this.secretStore.delete(ref);
      }
    }
    const res = this.handle.db
      .delete(plugins)
      .where(eq(plugins.id, id))
      .run();
    return res.changes > 0;
  }

  listBindingsForAgent(agentProfileId: string): AgentPluginBinding[] {
    const rows = this.handle.db
      .select()
      .from(agentPluginBindings)
      .where(eq(agentPluginBindings.agentProfileId, agentProfileId))
      .all();

    return rows.map((r) => ({
      agentProfileId: r.agentProfileId,
      pluginId: r.pluginId,
      enabled: r.enabled,
      trustPolicy: r.trustPolicy as PluginTrustPolicy,
      configOverride: safeParseJson<Record<string, unknown>>(
        r.configOverrideJson,
        {},
      ),
      updatedAt: r.updatedAt,
      plugin: this.getById(r.pluginId) ?? undefined,
    }));
  }

  setBindingsForAgent(
    agentProfileId: string,
    bindings: Array<{
      pluginId: string;
      enabled: boolean;
      trustPolicy?: PluginTrustPolicy;
      configOverride?: Record<string, unknown>;
    }>,
  ): AgentPluginBinding[] {
    const now = Date.now();
    this.handle.db
      .delete(agentPluginBindings)
      .where(eq(agentPluginBindings.agentProfileId, agentProfileId))
      .run();

    for (const item of bindings) {
      if (!this.getById(item.pluginId)) continue;
      this.handle.db
        .insert(agentPluginBindings)
        .values({
          agentProfileId,
          pluginId: item.pluginId,
          enabled: item.enabled,
          trustPolicy: item.trustPolicy || 'inherit',
          configOverrideJson: JSON.stringify(item.configOverride || {}),
          updatedAt: now,
        })
        .run();
    }

    return this.listBindingsForAgent(agentProfileId);
  }
}
