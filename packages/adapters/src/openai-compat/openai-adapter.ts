import OpenAI from 'openai';
import type { AdapterHealth, ReasoningEffort } from '@weagent/shared';
import type {
  AdapterRunContext,
  AdapterTurnResult,
  AgentAdapter,
} from '../base.js';

function mapEffortToOpenAI(
  effort: ReasoningEffort | undefined,
): 'low' | 'medium' | 'high' | undefined {
  if (!effort || effort === 'default') return undefined;
  if (effort === 'minimal') return 'low';
  if (effort === 'xhigh' || effort === 'max') return 'high';
  return effort;
}

const DEFAULT_OPENAI_MODELS = [
  { id: 'gpt-4o-mini', name: 'GPT-4o Mini' },
  { id: 'gpt-4o', name: 'GPT-4o' },
  { id: 'deepseek-chat', name: 'DeepSeek Chat' },
  { id: 'qwen-plus', name: 'Qwen Plus' },
  { id: 'llama3.1', name: 'Ollama Llama 3.1' },
];

export class OpenAICompatAdapter implements AgentAdapter {
  readonly providerType = 'openai_compat' as const;
  readonly isStatefulSession = false;

  async runTurn(ctx: AdapterRunContext): Promise<AdapterTurnResult> {
    const baseURL =
      ctx.agentProfile.config.baseURL?.trim() || 'https://api.openai.com/v1';
    const isLocalServer =
      ctx.agentProfile.config.authMode === 'local_server' ||
      (/localhost|127\.0\.0\.1/.test(baseURL) &&
        (baseURL.includes('11434') || baseURL.includes('1234')));
    const apiKey =
      ctx.apiKey ||
      process.env.OPENAI_API_KEY ||
      (isLocalServer ? 'local-no-key' : '');

    if (!apiKey) {
      throw new Error(
        'OpenAI 兼容 API Key 未配置：请在「通讯录」中编辑该联系人填写 API Key（如使用本地 Ollama 可填写 http://127.0.0.1:11434/v1）。',
      );
    }

    const client = new OpenAI({
      apiKey,
      baseURL,
    });

    const systemParts = [
      ctx.agentProfile.systemPrompt?.trim(),
      ctx.resolvedPlugins.skillsPromptAppend?.trim(),
    ].filter(Boolean);

    const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [];
    if (systemParts.length > 0) {
      messages.push({ role: 'system', content: systemParts.join('\n\n') });
    }
    for (const h of ctx.history) {
      messages.push({
        role: h.role === 'assistant' ? 'assistant' : 'user',
        content:
          h.name && h.role !== 'user' ? `[${h.name}]: ${h.content}` : h.content,
      });
    }
    messages.push({ role: 'user', content: ctx.prompt });

    const reasoningEffort = mapEffortToOpenAI(
      ctx.agentProfile.config.reasoningEffort,
    );

    let finalText = '';
    const reqPayload: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming & {
      reasoning_effort?: 'low' | 'medium' | 'high';
    } = {
      model: ctx.agentProfile.modelId || 'gpt-4o-mini',
      messages,
      stream: true,
      temperature: ctx.agentProfile.config.temperature,
    };
    if (reasoningEffort) {
      reqPayload.reasoning_effort = reasoningEffort;
    }

    const stream = await client.chat.completions.create(reqPayload, {
      signal: ctx.signal,
    });

    for await (const chunk of stream) {
      if (ctx.signal.aborted) {
        return { externalSessionId: null, finalText, aborted: true };
      }
      const choice = chunk.choices?.[0];
      const delta = choice?.delta as
        | { content?: string | null; reasoning_content?: string | null }
        | undefined;
      if (delta?.reasoning_content) {
        ctx.emit({
          type: 'thinking_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: delta.reasoning_content,
        });
      }
      if (delta?.content) {
        finalText += delta.content;
        ctx.emit({
          type: 'text_delta',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          delta: delta.content,
        });
      }
    }

    return {
      externalSessionId: null,
      finalText,
      aborted: ctx.signal.aborted,
    };
  }

  async disposeAll(): Promise<void> {
    // Stateless HTTP requests aborted via AbortSignal
  }

  async healthCheck(): Promise<AdapterHealth> {
    return {
      providerType: 'openai_compat',
      available: true,
      message: 'OpenAI 兼容接口适配器已就绪（支持 GPT / DeepSeek / Qwen / Ollama）',
      defaultModels: DEFAULT_OPENAI_MODELS,
    };
  }
}
