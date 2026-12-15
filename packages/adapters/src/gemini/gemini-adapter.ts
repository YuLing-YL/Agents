import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  GoogleGenAI,
  type Content,
  type FunctionCall,
  type FunctionDeclaration,
  type Part,
} from '@google/genai';
import { McpClientPool, type McpUpstreamClient } from '@weagent/mcp-hub';
import type { AdapterHealth, ReasoningEffort } from '@weagent/shared';
import type {
  AdapterRunContext,
  AdapterTurnResult,
  AgentAdapter,
} from '../base.js';
import { runDetachedCliProcess } from '../cli-process.js';

const execFileAsync = promisify(execFile);
const MAX_TOOL_ROUNDS = 8;

interface BoundGeminiMcpTool {
  functionName: string;
  serverName: string;
  toolName: string;
  client: McpUpstreamClient;
}

export function sanitizeGeminiToolName(
  serverName: string,
  toolName: string,
  usedNames: Set<string>,
): string {
  const s = serverName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const t = toolName.replace(/[^a-zA-Z0-9_-]/g, '_');
  let base = `${s}__${t}`;
  if (!/^[a-zA-Z_]/.test(base)) {
    base = `mcp_${base}`;
  }
  base = base.slice(0, 64) || 'mcp_tool';
  let candidate = base;
  let counter = 2;
  while (usedNames.has(candidate)) {
    const suffix = `_${counter++}`;
    candidate = `${base.slice(0, 64 - suffix.length)}${suffix}`;
  }
  usedNames.add(candidate);
  return candidate;
}

export function buildGeminiCliArgs(
  ctx: AdapterRunContext,
  fullPrompt: string,
): string[] {
  const approvalMode =
    ctx.effectiveTier === 'read_only'
      ? 'plan'
      : ctx.effectiveTier === 'full_auto'
        ? 'yolo'
        : 'auto_edit';
  const args = [
    '-p',
    fullPrompt,
    '--output-format',
    'stream-json',
    '--approval-mode',
    approvalMode,
  ];
  if (ctx.agentProfile.modelId) {
    args.push('-m', ctx.agentProfile.modelId);
  }
  return args;
}

function mapEffortToThinkingBudget(
  effort: ReasoningEffort | undefined,
  modelId: string,
): number | undefined {
  if (!effort || effort === 'default') return undefined;
  if (modelId.includes('2.0-flash')) return undefined;
  switch (effort) {
    case 'minimal':
      return 0;
    case 'low':
      return 1024;
    case 'medium':
      return 8192;
    case 'high':
      return 24576;
    case 'xhigh':
    case 'max':
      return 32768;
  }
}

const DEFAULT_GEMINI_MODELS = [
  { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
  { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
  { id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash' },
];

export class GeminiAdapter implements AgentAdapter {
  readonly providerType = 'gemini' as const;
  readonly isStatefulSession = false;
  private readonly mcpPool = new McpClientPool();

  async runTurn(ctx: AdapterRunContext): Promise<AdapterTurnResult> {
    if (ctx.agentProfile.config.authMode === 'cli') {
      return this.runViaCli(ctx);
    }

    const apiKey = ctx.apiKey || process.env.GEMINI_API_KEY || '';
    if (!apiKey) {
      throw new Error(
        'Gemini API Key 未配置：请在「通讯录」中编辑该联系人填写 API Key（密钥将加密保存在本机钥匙串中）。',
      );
    }

    const ai = new GoogleGenAI({ apiKey });

    // Connect all bound MCP servers (agent-hub + external plugins) for native function calling
    const functionDeclarations: FunctionDeclaration[] = [];
    const toolBindings = new Map<string, BoundGeminiMcpTool>();
    const usedNames = new Set<string>();

    for (const srv of ctx.resolvedPlugins.mcpServers) {
      const mcpClient = this.mcpPool.getOrCreate(
        `${ctx.chatId}:${ctx.agentProfile.id}:${srv.pluginId}`,
        srv,
      );
      try {
        const tools = await mcpClient.listTools(ctx.signal);
        for (const tool of tools) {
          const fnName = sanitizeGeminiToolName(srv.name, tool.name, usedNames);
          toolBindings.set(fnName, {
            functionName: fnName,
            serverName: srv.name,
            toolName: tool.name,
            client: mcpClient,
          });
          functionDeclarations.push({
            name: fnName,
            description: tool.description || `${srv.name}: ${tool.name}`,
            parametersJsonSchema: tool.inputSchema || {
              type: 'object',
              properties: {},
            },
          });
        }
      } catch {
        // Silently skip unreachable MCP servers so chat still works cleanly
      }
    }

    const systemInstructionParts = [
      ctx.agentProfile.systemPrompt?.trim(),
      ctx.resolvedPlugins.skillsPromptAppend?.trim(),
    ].filter(Boolean);
    const systemInstruction = systemInstructionParts.join('\n\n') || undefined;

    const contents: Content[] = [
      ...ctx.history.map((h) => ({
        role: h.role === 'assistant' ? ('model' as const) : ('user' as const),
        parts: [
          {
            text:
              h.name && h.role !== 'user' ? `[${h.name}]: ${h.content}` : h.content,
          },
        ],
      })),
      {
        role: 'user' as const,
        parts: [{ text: ctx.prompt }],
      },
    ];

    const modelId = ctx.agentProfile.modelId || 'gemini-2.5-flash';
    const thinkingBudget = mapEffortToThinkingBudget(
      ctx.agentProfile.config.reasoningEffort,
      modelId,
    );

    let finalText = '';

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      if (ctx.signal.aborted) {
        return { externalSessionId: null, finalText, aborted: true };
      }

      const stream = await ai.models.generateContentStream({
        model: modelId,
        contents,
        config: {
          systemInstruction,
          abortSignal: ctx.signal,
          ...(thinkingBudget !== undefined
            ? { thinkingConfig: { thinkingBudget } }
            : {}),
          ...(functionDeclarations.length > 0
            ? { tools: [{ functionDeclarations }] }
            : {}),
        },
      });

      const modelParts: Part[] = [];
      const roundCalls: Array<{
        id: string;
        name: string;
        args: Record<string, unknown>;
      }> = [];

      for await (const chunk of stream) {
        if (ctx.signal.aborted) {
          return { externalSessionId: null, finalText, aborted: true };
        }
        const candidateParts = (
          chunk as unknown as {
            candidates?: Array<{
              content?: { parts?: Part[] };
            }>;
          }
        ).candidates?.[0]?.content?.parts;

        if (candidateParts?.length) {
          for (const part of candidateParts) {
            modelParts.push(part);
            if (part.functionCall?.name) {
              const fc: FunctionCall = part.functionCall;
              roundCalls.push({
                id: fc.id || `gem_tc_${crypto.randomUUID().slice(0, 8)}`,
                name: fc.name!,
                args: (fc.args as Record<string, unknown>) || {},
              });
            }
            if (!part.text) continue;
            if (part.thought) {
              ctx.emit({
                type: 'thinking_delta',
                runId: ctx.runId,
                chatId: ctx.chatId,
                agentProfileId: ctx.agentProfile.id,
                messageId: ctx.messageId,
                delta: part.text,
              });
            } else {
              finalText += part.text;
              ctx.emit({
                type: 'text_delta',
                runId: ctx.runId,
                chatId: ctx.chatId,
                agentProfileId: ctx.agentProfile.id,
                messageId: ctx.messageId,
                delta: part.text,
              });
            }
          }
        } else {
          if (chunk.functionCalls?.length) {
            for (const fc of chunk.functionCalls) {
              if (!fc.name) continue;
              modelParts.push({ functionCall: fc });
              roundCalls.push({
                id: fc.id || `gem_tc_${crypto.randomUUID().slice(0, 8)}`,
                name: fc.name,
                args: (fc.args as Record<string, unknown>) || {},
              });
            }
          }
          if (chunk.text) {
            modelParts.push({ text: chunk.text });
            finalText += chunk.text;
            ctx.emit({
              type: 'text_delta',
              runId: ctx.runId,
              chatId: ctx.chatId,
              agentProfileId: ctx.agentProfile.id,
              messageId: ctx.messageId,
              delta: chunk.text,
            });
          }
        }
      }

      if (roundCalls.length === 0) {
        break;
      }

      contents.push({
        role: 'model',
        parts: modelParts,
      });

      const responseParts: Part[] = [];
      for (const call of roundCalls) {
        if (ctx.signal.aborted) {
          return { externalSessionId: null, finalText, aborted: true };
        }
        const binding = toolBindings.get(call.name);
        const title = binding
          ? `${binding.serverName}:${binding.toolName}`
          : call.name;

        ctx.emit({
          type: 'tool_call_start',
          runId: ctx.runId,
          chatId: ctx.chatId,
          agentProfileId: ctx.agentProfile.id,
          messageId: ctx.messageId,
          toolCall: {
            type: 'tool_call',
            toolCallId: call.id,
            title,
            kind: 'mcp_tool',
            status: 'running',
            input: call.args,
          },
        });

        let outputText = '';
        let status: 'completed' | 'failed' = 'completed';

        if (!binding) {
          outputText = `未找到对应的 MCP 工具: ${call.name}`;
          status = 'failed';
        } else {
          try {
            const outcome = await binding.client.callTool(
              binding.toolName,
              call.args,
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
          toolCallId: call.id,
          status,
          output: outputText,
        });

        responseParts.push({
          functionResponse: {
            id: call.id,
            name: call.name,
            response:
              status === 'failed'
                ? { error: outputText }
                : { output: outputText },
          },
        });
      }

      contents.push({
        role: 'user',
        parts: responseParts,
      });
    }

    return {
      externalSessionId: null,
      finalText,
      aborted: ctx.signal.aborted,
    };
  }

  private async runViaCli(ctx: AdapterRunContext): Promise<AdapterTurnResult> {
    const cliPath = ctx.agentProfile.config.cliPath?.trim() || 'gemini';
    const promptParts = [
      ctx.agentProfile.systemPrompt?.trim()
        ? `[系统人设]\n${ctx.agentProfile.systemPrompt.trim()}`
        : '',
      ctx.resolvedPlugins.skillsPromptAppend?.trim(),
      ...ctx.history
        .slice(-10)
        .map((h) => `${h.role === 'assistant' ? 'Assistant' : 'User'}: ${h.content}`),
      ctx.prompt,
    ].filter(Boolean);
    const fullPrompt = promptParts.join('\n\n');

    const args = buildGeminiCliArgs(ctx, fullPrompt);

    let finalText = '';
    try {
      const res = await runDetachedCliProcess({
        command: cliPath,
        args,
        cwd: ctx.cwd,
        signal: ctx.signal,
        onStdoutLine: (line) => {
          try {
            const obj = JSON.parse(line) as Record<string, unknown>;
            if (obj.type === 'tool_use') {
              const id = String(
                obj.tool_id || obj.toolCallId || obj.id || `gem_${Date.now()}`,
              );
              const name = String(obj.tool_name || obj.name || '工具调用');
              ctx.emit({
                type: 'tool_call_start',
                runId: ctx.runId,
                chatId: ctx.chatId,
                agentProfileId: ctx.agentProfile.id,
                messageId: ctx.messageId,
                toolCall: {
                  type: 'tool_call',
                  toolCallId: id,
                  title: name,
                  kind: name,
                  status: 'running',
                  input: obj.parameters ?? obj.input,
                },
              });
              return;
            }
            if (obj.type === 'tool_result') {
              const id = String(obj.tool_id || obj.toolCallId || obj.id || '');
              if (id) {
                ctx.emit({
                  type: 'tool_call_end',
                  runId: ctx.runId,
                  chatId: ctx.chatId,
                  agentProfileId: ctx.agentProfile.id,
                  messageId: ctx.messageId,
                  toolCallId: id,
                  status:
                    obj.status === 'error' || obj.is_error ? 'failed' : 'completed',
                  output: obj.output ?? obj.result ?? obj.error,
                });
              }
              return;
            }
            const delta =
              typeof obj.content === 'string'
                ? obj.content
                : typeof obj.text === 'string'
                  ? obj.text
                  : typeof obj.delta === 'string'
                    ? obj.delta
                    : '';
            if (
              delta &&
              (obj.type === 'message' ||
                obj.role === 'assistant' ||
                obj.type === 'text' ||
                !obj.type)
            ) {
              finalText += delta;
              ctx.emit({
                type: 'text_delta',
                runId: ctx.runId,
                chatId: ctx.chatId,
                agentProfileId: ctx.agentProfile.id,
                messageId: ctx.messageId,
                delta,
              });
            } else if (typeof obj.response === 'string' && !finalText) {
              finalText = obj.response;
              ctx.emit({
                type: 'text_delta',
                runId: ctx.runId,
                chatId: ctx.chatId,
                agentProfileId: ctx.agentProfile.id,
                messageId: ctx.messageId,
                delta: obj.response,
              });
            }
          } catch {
            // fallback if plain text line
            finalText += (finalText ? '\n' : '') + line;
            ctx.emit({
              type: 'text_delta',
              runId: ctx.runId,
              chatId: ctx.chatId,
              agentProfileId: ctx.agentProfile.id,
              messageId: ctx.messageId,
              delta: line,
            });
          }
        },
      });

      if (res.aborted) {
        return { externalSessionId: null, finalText, aborted: true };
      }
      if (res.exitCode !== 0 && !finalText) {
        throw new Error(`Gemini CLI 执行失败（exit=${res.exitCode}）：${res.stderr}`);
      }
      return { externalSessionId: null, finalText };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/ENOENT/.test(msg)) {
        throw new Error(
          `未找到 gemini CLI（路径：${cliPath}）。可运行 "npm i -g @google/gemini-cli && gemini"，或在联系人中切换为「官方 SDK + API Key」模式。`,
        );
      }
      throw err;
    }
  }

  async disposeAll(): Promise<void> {
    await this.mcpPool.disposeAll();
  }

  async healthCheck(): Promise<AdapterHealth> {
    let cliInstalled = false;
    try {
      await execFileAsync('which', ['gemini'], { timeout: 2000 });
      cliInstalled = true;
    } catch {
      cliInstalled = false;
    }
    return {
      providerType: 'gemini',
      available: true,
      cliInstalled,
      message: cliInstalled
        ? 'Gemini SDK 已就绪，同时检测到本机 gemini CLI'
        : 'Gemini 官方 SDK 已就绪（在通讯录填入 API Key 即可使用）',
      defaultModels: DEFAULT_GEMINI_MODELS,
    };
  }
}
