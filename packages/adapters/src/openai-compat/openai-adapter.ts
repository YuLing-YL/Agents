import crypto from 'node:crypto';
import OpenAI from 'openai';
import { McpUpstreamClient } from '@weagent/mcp-hub';
import type { AdapterHealth, ReasoningEffort } from '@weagent/shared';
import type {
  AdapterRunContext,
  AdapterTurnResult,
  AgentAdapter,
} from '../base.js';

const MAX_TOOL_ROUNDS = 8;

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

interface BoundMcpTool {
  functionName: string;
  serverName: string;
  toolName: string;
  client: McpUpstreamClient;
}

function sanitizeToolFunctionName(
  serverName: string,
  toolName: string,
  usedNames: Set<string>,
): string {
  const s = serverName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const t = toolName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const base = `${s}__${t}`.slice(0, 58) || 'mcp_tool';
  let candidate = base;
  let counter = 2;
  while (usedNames.has(candidate)) {
    const suffix = `_${counter++}`;
    candidate = `${base.slice(0, 64 - suffix.length)}${suffix}`;
  }
  usedNames.add(candidate);
  return candidate;
}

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

    // Connect all bound MCP servers (agent-hub + external HTTP/Stdio plugins)
    const mcpClients: McpUpstreamClient[] = [];
    const openAiTools: OpenAI.Chat.Completions.ChatCompletionTool[] = [];
    const toolBindings = new Map<string, BoundMcpTool>();
    const usedFnNames = new Set<string>();

    for (const srv of ctx.resolvedPlugins.mcpServers) {
      const mcpClient = new McpUpstreamClient(srv);
      mcpClients.push(mcpClient);
      try {
        const tools = await mcpClient.listTools(ctx.signal);
        for (const tool of tools) {
          const fnName = sanitizeToolFunctionName(
            srv.name,
            tool.name,
            usedFnNames,
          );
          toolBindings.set(fnName, {
            functionName: fnName,
            serverName: srv.name,
            toolName: tool.name,
            client: mcpClient,
          });
          openAiTools.push({
            type: 'function',
            function: {
              name: fnName,
              description:
                tool.description || `${srv.name}: ${tool.name}`,
              parameters: (tool.inputSchema as Record<string, unknown>) || {
                type: 'object',
                properties: {},
              },
            },
          });
        }
      } catch {
        // Silently skip unreachable MCP servers so chat still works cleanly
      }
    }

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

    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        if (ctx.signal.aborted) {
          return { externalSessionId: null, finalText, aborted: true };
        }

        const reqPayload: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming & {
          reasoning_effort?: 'low' | 'medium' | 'high';
        } = {
          model: ctx.agentProfile.modelId || 'gpt-4o-mini',
          messages,
          stream: true,
          temperature: ctx.agentProfile.config.temperature,
          ...(openAiTools.length > 0
            ? { tools: openAiTools, tool_choice: 'auto' as const }
            : {}),
        };
        if (reasoningEffort) {
          reqPayload.reasoning_effort = reasoningEffort;
        }

        const stream = await client.chat.completions.create(reqPayload, {
          signal: ctx.signal,
        });

        let roundText = '';
        const pendingToolCalls = new Map<
          number,
          { id: string; name: string; arguments: string }
        >();

        for await (const chunk of stream) {
          if (ctx.signal.aborted) {
            return { externalSessionId: null, finalText, aborted: true };
          }
          const choice = chunk.choices?.[0];
          const delta = choice?.delta as
            | {
                content?: string | null;
                reasoning_content?: string | null;
                tool_calls?: Array<{
                  index: number;
                  id?: string;
                  function?: { name?: string; arguments?: string };
                }>;
              }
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
            roundText += delta.content;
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

          if (Array.isArray(delta?.tool_calls)) {
            for (const tcDelta of delta.tool_calls) {
              const idx = tcDelta.index ?? 0;
              let entry = pendingToolCalls.get(idx);
              if (!entry) {
                entry = {
                  id: tcDelta.id || `tc_${crypto.randomUUID().slice(0, 8)}`,
                  name: tcDelta.function?.name || '',
                  arguments: tcDelta.function?.arguments || '',
                };
                pendingToolCalls.set(idx, entry);
              } else {
                if (tcDelta.id) entry.id = tcDelta.id;
                if (tcDelta.function?.name) entry.name += tcDelta.function.name;
                if (tcDelta.function?.arguments) {
                  entry.arguments += tcDelta.function.arguments;
                }
              }
            }
          }
        }

        if (pendingToolCalls.size === 0) {
          break;
        }

        const orderedCalls = Array.from(pendingToolCalls.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([, v]) => v);

        messages.push({
          role: 'assistant',
          content: roundText || null,
          tool_calls: orderedCalls.map((tc) => ({
            id: tc.id,
            type: 'function' as const,
            function: {
              name: tc.name,
              arguments: tc.arguments || '{}',
            },
          })),
        });

        for (const tc of orderedCalls) {
          if (ctx.signal.aborted) {
            return { externalSessionId: null, finalText, aborted: true };
          }

          const binding = toolBindings.get(tc.name);
          let parsedArgs: Record<string, unknown> = {};
          let parseErr: string | null = null;
          if (tc.arguments.trim()) {
            try {
              parsedArgs = JSON.parse(tc.arguments) as Record<string, unknown>;
            } catch (err) {
              parseErr = `工具参数 JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`;
            }
          }

          const title = binding
            ? `${binding.serverName}:${binding.toolName}`
            : tc.name;

          ctx.emit({
            type: 'tool_call_start',
            runId: ctx.runId,
            chatId: ctx.chatId,
            agentProfileId: ctx.agentProfile.id,
            messageId: ctx.messageId,
            toolCall: {
              type: 'tool_call',
              toolCallId: tc.id,
              title,
              kind: 'mcp_tool',
              status: 'running',
              input: parsedArgs,
            },
          });

          let outputText = '';
          let status: 'completed' | 'failed' = 'completed';

          if (!binding) {
            outputText = `未找到对应的 MCP 工具: ${tc.name}`;
            status = 'failed';
          } else if (parseErr) {
            outputText = parseErr;
            status = 'failed';
          } else {
            try {
              const outcome = await binding.client.callTool(
                binding.toolName,
                parsedArgs,
                ctx.signal,
              );
              outputText = outcome.contentText;
              if (outcome.isError) status = 'failed';
            } catch (err) {
              outputText = err instanceof Error ? err.message : String(err);
              status = 'failed';
            }
          }

          ctx.emit({
            type: 'tool_call_end',
            runId: ctx.runId,
            chatId: ctx.chatId,
            agentProfileId: ctx.agentProfile.id,
            messageId: ctx.messageId,
            toolCallId: tc.id,
            status,
            output: outputText,
          });

          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: outputText,
          });
        }
      }

      return {
        externalSessionId: null,
        finalText,
        aborted: ctx.signal.aborted,
      };
    } finally {
      await Promise.allSettled(mcpClients.map((c) => c.dispose()));
    }
  }

  async disposeAll(): Promise<void> {
    // Stateless HTTP requests aborted via AbortSignal
  }

  async healthCheck(): Promise<AdapterHealth> {
    return {
      providerType: 'openai_compat',
      available: true,
      message: 'OpenAI 兼容接口适配器已就绪（支持 GPT / DeepSeek / Qwen / Ollama / 原生 MCP 工具调用）',
      defaultModels: DEFAULT_OPENAI_MODELS,
    };
  }
}
