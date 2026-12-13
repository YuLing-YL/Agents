import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { GoogleGenAI } from '@google/genai';
import type { AdapterHealth, ReasoningEffort } from '@weagent/shared';
import type {
  AdapterRunContext,
  AdapterTurnResult,
  AgentAdapter,
} from '../base.js';
import { runDetachedCliProcess } from '../cli-process.js';

const execFileAsync = promisify(execFile);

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

    const systemInstructionParts = [
      ctx.agentProfile.systemPrompt?.trim(),
      ctx.resolvedPlugins.skillsPromptAppend?.trim(),
    ].filter(Boolean);
    const systemInstruction = systemInstructionParts.join('\n\n') || undefined;

    const contents = [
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
    const stream = await ai.models.generateContentStream({
      model: modelId,
      contents,
      config: {
        systemInstruction,
        abortSignal: ctx.signal,
        ...(thinkingBudget !== undefined ? { thinkingConfig: { thinkingBudget } } : {}),
      },
    });

    for await (const chunk of stream) {
      if (ctx.signal.aborted) {
        return { externalSessionId: null, finalText, aborted: true };
      }
      const candidates = (
        chunk as unknown as {
          candidates?: Array<{
            content?: { parts?: Array<{ text?: string; thought?: boolean }> };
          }>;
        }
      ).candidates;

      if (candidates?.[0]?.content?.parts?.length) {
        for (const part of candidates[0].content.parts) {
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
      } else if (chunk.text) {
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

    const args = ['-p', fullPrompt, '--output-format', 'stream-json'];
    if (ctx.agentProfile.modelId) {
      args.push('-m', ctx.agentProfile.modelId);
    }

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
            const delta =
              typeof obj.content === 'string'
                ? obj.content
                : typeof obj.text === 'string'
                  ? obj.text
                  : typeof obj.delta === 'string'
                    ? obj.delta
                    : '';
            if (delta && (obj.type === 'message' || obj.role === 'assistant' || obj.type === 'text' || !obj.type)) {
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
    // Stateless SDK calls aborted via AbortSignal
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
