import { execFileSync, spawn } from 'node:child_process';
import type { AdapterHealth } from '@weagent/shared';
import type {
  AdapterRunContext,
  AdapterTurnResult,
  AgentAdapter,
} from '../base.js';

export interface DesktopBridgeIO {
  copyToClipboard: (text: string) => void;
  openApp: (appTarget: string) => void;
}

const defaultMacBridgeIO: DesktopBridgeIO = {
  copyToClipboard: (text: string) => {
    if (process.platform === 'darwin') {
      execFileSync('pbcopy', [], { input: text, stdio: ['pipe', 'ignore', 'ignore'] });
    }
  },
  openApp: (appTarget: string) => {
    if (process.platform === 'darwin' && appTarget) {
      const child = spawn('open', ['-a', appTarget], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    }
  },
};

export class DesktopBridgeAdapter implements AgentAdapter {
  readonly providerType = 'desktop_bridge' as const;
  readonly isStatefulSession = false;

  constructor(private readonly bridgeIO: DesktopBridgeIO = defaultMacBridgeIO) {}

  async runTurn(ctx: AdapterRunContext): Promise<AdapterTurnResult> {
    const appName =
      ctx.agentProfile.config.appName?.trim() ||
      ctx.agentProfile.name ||
      '桌面 AI 客户端';
    const appTarget =
      ctx.agentProfile.config.appPath?.trim() || appName;

    const recentContext = ctx.history
      .slice(-4)
      .map((h) => `${h.role === 'assistant' ? appName : '用户'}：${h.content}`)
      .join('\n');

    const promptSections = [
      ctx.agentProfile.systemPrompt?.trim()
        ? `【角色要求】\n${ctx.agentProfile.systemPrompt.trim()}`
        : '',
      ctx.resolvedPlugins.skillsPromptAppend?.trim() || '',
      recentContext ? `【近期上下文】\n${recentContext}` : '',
      `【当前任务】\n${ctx.prompt}`,
    ].filter(Boolean);

    const promptText = promptSections.join('\n\n');

    try {
      this.bridgeIO.copyToClipboard(promptText);
    } catch {
      // Clipboard copy best effort; card still exposes promptText
    }
    try {
      this.bridgeIO.openApp(appTarget);
    } catch {
      // App activation best effort
    }

    const res = await ctx.requestExternalHandoff({
      appName,
      appPath: ctx.agentProfile.config.appPath,
      promptText,
    });

    if (res.action === 'cancel' || ctx.signal.aborted) {
      return {
        externalSessionId: null,
        finalText: '',
        aborted: true,
      };
    }

    const replyText = (res.replyText || '').trim();
    if (replyText) {
      ctx.emit({
        type: 'text_delta',
        runId: ctx.runId,
        chatId: ctx.chatId,
        agentProfileId: ctx.agentProfile.id,
        messageId: ctx.messageId,
        delta: replyText,
      });
    }

    return {
      externalSessionId: null,
      finalText: replyText,
    };
  }

  async disposeAll(): Promise<void> {}

  async healthCheck(): Promise<AdapterHealth> {
    return {
      providerType: 'desktop_bridge',
      available: true,
      message: '外部桌面端桥接已就绪（支持 Doubao / WorkBuddy / ChatGPT / Gemini 客户端免 API Key 协同）',
      defaultModels: [
        { id: 'doubao-desktop-work', name: '豆包桌面端（含豆包工作）' },
      ],
    };
  }
}
