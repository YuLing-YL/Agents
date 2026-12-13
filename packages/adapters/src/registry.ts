import os from 'node:os';
import path from 'node:path';
import type {
  AdapterHealth,
  ProviderModelOption,
  ProviderType,
} from '@weagent/shared';
import { AntigravityAcpAdapter } from './antigravity/acp-adapter.js';
import type { AgentAdapter } from './base.js';
import { ClaudeCliAdapter } from './claude/claude-adapter.js';
import {
  CodexCliAdapter,
  listCodexCachedModels,
} from './codex/codex-adapter.js';
import {
  DeepSeekHarnessAdapter,
  listDeepSeekHarnessModels,
} from './deepseek-harness/dsh-adapter.js';
import { listLmStudioLocalModels } from './discovery.js';
import { DesktopBridgeAdapter } from './desktop-bridge/desktop-bridge-adapter.js';
import {
  DEFAULT_DOUBAO_CLI_MODELS,
  DoubaoCliAdapter,
} from './doubao/doubao-cli-adapter.js';
import { GeminiAdapter } from './gemini/gemini-adapter.js';
import { OpenAICompatAdapter } from './openai-compat/openai-adapter.js';
import {
  WorkBuddyCliAdapter,
  listWorkBuddyModels,
} from './workbuddy/workbuddy-adapter.js';

export class AdapterRegistry {
  private readonly adapters = new Map<ProviderType, AgentAdapter>();

  constructor(customAdapters?: Partial<Record<ProviderType, AgentAdapter>>) {
    const defaults: AgentAdapter[] = [
      customAdapters?.antigravity ?? new AntigravityAcpAdapter(),
      customAdapters?.workbuddy ?? new WorkBuddyCliAdapter(),
      customAdapters?.deepseek_harness ?? new DeepSeekHarnessAdapter(),
      customAdapters?.doubao_cli ?? new DoubaoCliAdapter(),
      customAdapters?.codex ?? new CodexCliAdapter(),
      customAdapters?.claude ?? new ClaudeCliAdapter(),
      customAdapters?.gemini ?? new GeminiAdapter(),
      customAdapters?.openai_compat ?? new OpenAICompatAdapter(),
      customAdapters?.desktop_bridge ?? new DesktopBridgeAdapter(),
    ];
    for (const adapter of defaults) {
      this.adapters.set(adapter.providerType, adapter);
    }
  }

  get(providerType: ProviderType): AgentAdapter {
    const adapter = this.adapters.get(providerType);
    if (!adapter) {
      throw new Error(`不支持的适配器类型: ${providerType}`);
    }
    return adapter;
  }

  async listHealth(): Promise<AdapterHealth[]> {
    return Promise.all(
      Array.from(this.adapters.values()).map((a) => a.healthCheck()),
    );
  }

  async listAntigravityModels(): Promise<ProviderModelOption[]> {
    const agy = this.adapters.get('antigravity');
    if (agy && agy instanceof AntigravityAcpAdapter) {
      return agy.listModels();
    }
    return [];
  }

  async listModelsForProvider(
    providerType: ProviderType,
  ): Promise<ProviderModelOption[]> {
    switch (providerType) {
      case 'antigravity':
        return this.listAntigravityModels();
      case 'workbuddy':
        return listWorkBuddyModels();
      case 'deepseek_harness':
        return listDeepSeekHarnessModels();
      case 'doubao_cli':
        return DEFAULT_DOUBAO_CLI_MODELS;
      case 'codex':
        return listCodexCachedModels();
      case 'claude':
        return [
          {
            id: 'claude-sonnet-4-5',
            name: 'Claude Sonnet 4.5',
            supportedEfforts: ['low', 'medium', 'high', 'max'],
            defaultEffort: 'default',
          },
          {
            id: 'claude-opus-4-1',
            name: 'Claude Opus 4.1',
            supportedEfforts: ['low', 'medium', 'high', 'max'],
            defaultEffort: 'default',
          },
          {
            id: 'claude-haiku-4-5',
            name: 'Claude Haiku 4.5',
            supportedEfforts: ['low', 'medium', 'high'],
            defaultEffort: 'default',
          },
        ];
      case 'gemini':
        return [
          {
            id: 'gemini-2.5-flash',
            name: 'Gemini 2.5 Flash',
            supportedEfforts: ['minimal', 'low', 'medium', 'high'],
            defaultEffort: 'default',
          },
          {
            id: 'gemini-2.5-pro',
            name: 'Gemini 2.5 Pro',
            supportedEfforts: ['minimal', 'low', 'medium', 'high'],
            defaultEffort: 'default',
          },
          {
            id: 'gemini-2.0-flash',
            name: 'Gemini 2.0 Flash',
            supportedEfforts: [],
          },
        ];
      case 'openai_compat': {
        const lmsBin = path.join(os.homedir(), '.lmstudio/bin/lms');
        const lmModels = await listLmStudioLocalModels(lmsBin, false);
        return [
          ...lmModels,
          { id: 'gpt-4o-mini', name: 'GPT-4o Mini', supportedEfforts: [] },
          { id: 'gpt-4o', name: 'GPT-4o', supportedEfforts: [] },
          { id: 'deepseek-chat', name: 'DeepSeek Chat', supportedEfforts: [] },
          {
            id: 'deepseek-reasoner',
            name: 'DeepSeek Reasoner',
            supportedEfforts: ['low', 'medium', 'high'],
            defaultEffort: 'default',
          },
          {
            id: 'o3',
            name: 'o3',
            supportedEfforts: ['low', 'medium', 'high'],
            defaultEffort: 'default',
          },
          {
            id: 'doubao-1.5-pro-32k',
            name: 'Doubao 1.5 Pro (火山方舟)',
            supportedEfforts: [],
          },
          {
            id: 'doubao-1.5-thinking-pro',
            name: 'Doubao 1.5 Thinking Pro',
            supportedEfforts: ['low', 'medium', 'high'],
            defaultEffort: 'default',
          },
          { id: 'qwen-plus', name: 'Qwen Plus', supportedEfforts: [] },
        ];
      }
      case 'desktop_bridge':
        return [
          {
            id: 'doubao-desktop-work',
            name: '豆包桌面端（含豆包工作）',
            supportedEfforts: [],
          },
          { id: 'chatgpt-desktop', name: 'ChatGPT 桌面端', supportedEfforts: [] },
          { id: 'gemini-desktop', name: 'Gemini 桌面端', supportedEfforts: [] },
        ];
    }
  }

  async disposeAll(): Promise<void> {
    await Promise.all(
      Array.from(this.adapters.values()).map((a) => a.disposeAll()),
    );
  }
}
