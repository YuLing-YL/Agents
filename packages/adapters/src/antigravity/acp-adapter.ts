import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  groupAntigravityModels,
  resolveAntigravityModelId,
  type AdapterHealth,
  type PermissionTier,
  type ProviderModelOption,
} from '@weagent/shared';
import { AcpWorkerPool, isWeAgentHubToolCall } from '../acp-client.js';
import type {
  AdapterRunContext,
  AdapterTurnResult,
  AgentAdapter,
} from '../base.js';

const execFileAsync = promisify(execFile);

export { isWeAgentHubToolCall };

export const DEFAULT_AGY_MODELS: Array<{ id: string; name: string }> = [
  { id: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
  { id: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
  { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
  { id: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
  { id: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
  { id: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' },
  { id: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
  { id: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)' },
  { id: 'gemini-4-hydrogen-medium', name: 'Gemini 4 Hydrogen (Medium)' },
  { id: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' },
  { id: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (XHigh)' },
  { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
  { id: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)' },
  { id: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
  { id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
  { id: 'claude-sonnet-5-5-low', name: 'Claude Sonnet 5.5 (Low)' },
  { id: 'claude-sonnet-5-5-medium', name: 'Claude Sonnet 5.5 (Medium)' },
  { id: 'claude-sonnet-5-5-high', name: 'Claude Sonnet 5.5 (High)' },
];

export const GROUPED_DEFAULT_AGY_MODELS: ProviderModelOption[] =
  groupAntigravityModels(DEFAULT_AGY_MODELS);

function mapTierToAcpMode(tier: PermissionTier): string {
  switch (tier) {
    case 'read_only':
      return 'default';
    case 'ask_all_writes':
      return 'default';
    case 'ask_high_risk':
      return 'auto';
    case 'full_auto':
      return 'auto';
  }
}

export class AntigravityAcpAdapter implements AgentAdapter {
  readonly providerType = 'antigravity' as const;
  readonly isStatefulSession = true;

  private readonly pool = new AcpWorkerPool('Antigravity');
  private cachedModels: ProviderModelOption[] | null = null;
  private cachedModelsAt = 0;

  async runTurn(ctx: AdapterRunContext): Promise<AdapterTurnResult> {
    const cliPath = ctx.agentProfile.config.cliPath?.trim() || 'agy';
    const systemAppendParts = [
      ctx.agentProfile.systemPrompt?.trim(),
      ctx.resolvedPlugins.skillsPromptAppend?.trim(),
      ctx.effectiveTier === 'read_only'
        ? '【严格只读约束】当前会话处于只读模式，禁止创建、修改、删除任何文件或执行改变状态的命令。'
        : '',
    ].filter(Boolean);
    const systemAppend = systemAppendParts.join('\n\n');

    const grouped = this.cachedModels || GROUPED_DEFAULT_AGY_MODELS;
    const resolvedModelId = ctx.agentProfile.modelId
      ? resolveAntigravityModelId(
          ctx.agentProfile.modelId,
          ctx.agentProfile.config.reasoningEffort,
          grouped,
        )
      : undefined;

    return this.pool.runTurn(ctx, {
      command: cliPath,
      spawnArgs: ['acp', '--stdio', '--include-default-customizations=false'],
      mcpServers: ctx.resolvedPlugins.mcpServers,
      sessionNewMeta: systemAppend
        ? { antigravity: { systemPrompt: { append: systemAppend } } }
        : undefined,
      modelId: resolvedModelId,
      modeId: mapTierToAcpMode(ctx.effectiveTier),
      buildPromptText: () => ctx.prompt,
      mapError: (err) => {
        const msg = err.message;
        if (/login|unauthenticated|unauthorized|auth|credential/i.test(msg)) {
          const authErr = new Error(
            `Antigravity 订阅登录态可能已失效，请在终端执行 "agy login" 后重试。(${msg})`,
          ) as Error & { authRequired?: boolean };
          authErr.authRequired = true;
          return authErr;
        }
        return err;
      },
    });
  }

  async abort(runId: string): Promise<void> {
    await this.pool.abort(runId);
  }

  async disposeSession(chatId: string, agentProfileId: string): Promise<void> {
    await this.pool.disposeSession(chatId, agentProfileId);
  }

  async disposeAll(): Promise<void> {
    await this.pool.disposeAll();
  }

  async listModels(cliPath = 'agy'): Promise<ProviderModelOption[]> {
    if (this.cachedModels && Date.now() - this.cachedModelsAt < 60_000) {
      return this.cachedModels;
    }
    try {
      const { stdout } = await execFileAsync(cliPath, ['models'], {
        timeout: 3500,
      });
      const models: Array<{ id: string; name: string }> = [];
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('Fetching')) continue;
        const parts = trimmed.split(/\t+/);
        if (parts.length >= 2) {
          models.push({ id: parts[0].trim(), name: parts[1].trim() });
        }
      }
      if (models.length > 0) {
        const grouped = groupAntigravityModels(models);
        this.cachedModels = grouped;
        this.cachedModelsAt = Date.now();
        return grouped;
      }
    } catch {
      // fallback
    }
    this.cachedModels = GROUPED_DEFAULT_AGY_MODELS;
    this.cachedModelsAt = Date.now();
    return GROUPED_DEFAULT_AGY_MODELS;
  }

  async healthCheck(): Promise<AdapterHealth> {
    try {
      const { stdout } = await execFileAsync('agy', ['--version'], {
        timeout: 5000,
      });
      const version = stdout.trim();
      const models = await this.listModels('agy');
      return {
        providerType: 'antigravity',
        available: true,
        cliInstalled: true,
        version,
        message: `Antigravity CLI v${version} 已就绪 (ACP 协议)`,
        defaultModels: models,
      };
    } catch (err) {
      return {
        providerType: 'antigravity',
        available: false,
        cliInstalled: false,
        message: `未检测到 agy CLI: ${err instanceof Error ? err.message : String(err)}`,
        defaultModels: GROUPED_DEFAULT_AGY_MODELS,
      };
    }
  }
}
