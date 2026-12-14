import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { DiscoveredSoftware, ProviderModelOption } from '@weagent/shared';
import { GROUPED_DEFAULT_AGY_MODELS } from './antigravity/acp-adapter.js';
import { listCodexCachedModels } from './codex/codex-adapter.js';
import { listDeepSeekHarnessModels } from './deepseek-harness/dsh-adapter.js';
import {
  DEFAULT_DOUBAO_CLI_MODELS,
  listDoubaoCliModels,
} from './doubao/doubao-cli-adapter.js';
import {
  DEFAULT_WORKBUDDY_MODELS,
  listWorkBuddyModels,
} from './workbuddy/workbuddy-adapter.js';

const execFileAsync = promisify(execFile);

export interface ScanLocalAiOptions {
  applicationsDir?: string;
  homeDir?: string;
  skipNetworkProbes?: boolean;
  isolatedScan?: boolean;
}

async function resolveBinary(
  candidates: string[],
  isolatedRoots?: string[],
): Promise<string | null> {
  for (const cand of candidates) {
    if (!cand) continue;
    if (cand.includes('/')) {
      if (
        isolatedRoots &&
        !isolatedRoots.some((root) => cand.startsWith(root))
      ) {
        continue;
      }
      try {
        fs.accessSync(cand, fs.constants.R_OK);
        if (cand.endsWith('.mjs') || cand.endsWith('.js')) {
          return cand;
        }
        fs.accessSync(cand, fs.constants.X_OK);
        return cand;
      } catch {
        continue;
      }
    }
    if (isolatedRoots) continue;
    try {
      const { stdout } = await execFileAsync('which', [cand], { timeout: 2000 });
      const resolved = stdout.trim().split(/\r?\n/)[0];
      if (resolved) return resolved;
    } catch {
      continue;
    }
  }
  return null;
}

async function readVersion(
  binPath: string,
  args = ['--version'],
): Promise<string | undefined> {
  try {
    const isJs = binPath.endsWith('.mjs') || binPath.endsWith('.js');
    const cmd = isJs ? process.execPath : binPath;
    const finalArgs = isJs ? [binPath, ...args] : args;
    const { stdout } = await execFileAsync(cmd, finalArgs, { timeout: 3500 });
    return stdout.trim().split(/\r?\n/)[0]?.slice(0, 60) || undefined;
  } catch {
    return undefined;
  }
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 1500): Promise<T | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function listLmStudioLocalModels(
  lmsBin: string | null,
  skipNetworkProbes = false,
): Promise<ProviderModelOption[]> {
  if (!skipNetworkProbes) {
    const httpRes = await fetchJsonWithTimeout<{ data?: Array<{ id: string }> }>(
      'http://127.0.0.1:1234/v1/models',
    );
    const httpModels = (httpRes?.data || []).map((m) => ({
      id: m.id,
      name: m.id,
    }));
    if (httpModels.length > 0) return httpModels;

    if (lmsBin) {
      try {
        const { stdout } = await execFileAsync(lmsBin, ['ls', '--json'], {
          timeout: 3000,
        });
        const jsonLine = stdout
          .split(/\r?\n/)
          .find((l) => l.trim().startsWith('['));
        if (jsonLine) {
          const parsed = JSON.parse(jsonLine) as Array<{
            type?: string;
            modelKey?: string;
            displayName?: string;
          }>;
          const llmModels = parsed
            .filter((m) => m.type === 'llm' && typeof m.modelKey === 'string')
            .map((m) => ({
              id: m.modelKey!,
              name: m.displayName || m.modelKey!,
            }));
          if (llmModels.length > 0) return llmModels;
        }
      } catch {
        // fallback if lms ls fails or times out
      }
    }
  }
  return [];
}

export async function scanLocalAiSoftware(
  options: ScanLocalAiOptions = {},
): Promise<DiscoveredSoftware[]> {
  const homeDir = options.homeDir || os.homedir();
  const appsDir = options.applicationsDir || '/Applications';
  const skipNet = Boolean(options.skipNetworkProbes);
  const isolatedRoots = options.isolatedScan ? [homeDir, appsDir] : undefined;

  const appExists = (bundleName: string): string | undefined => {
    const p = path.join(appsDir, bundleName);
    return fs.existsSync(p) ? p : undefined;
  };

  const [
    agyBin,
    wbBin,
    dshBin,
    doubaoBin,
    codexBin,
    claudeBin,
    geminiBin,
    lmsBin,
    ollamaBin,
    ollamaTagsRes,
  ] = await Promise.all([
    resolveBinary(['agy', path.join(homeDir, '.local/bin/agy')], isolatedRoots),
    resolveBinary(
      [
        'codebuddy',
        path.join(homeDir, '.npm-global/bin/codebuddy'),
        path.join(homeDir, '.local/bin/codebuddy'),
        '/opt/homebrew/bin/codebuddy',
        '/usr/local/bin/codebuddy',
        path.join(
          appsDir,
          'WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs',
        ),
      ],
      isolatedRoots,
    ),
    resolveBinary(
      [
        'dsh',
        path.join(appsDir, 'DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'),
        path.join(homeDir, '.local/bin/dsh'),
      ],
      isolatedRoots,
    ),
    resolveBinary(
      [
        'doubao',
        path.join(homeDir, '.npm-global/bin/doubao'),
        path.join(homeDir, '.local/bin/doubao'),
        '/opt/homebrew/bin/doubao',
        '/usr/local/bin/doubao',
      ],
      isolatedRoots,
    ),
    resolveBinary(
      [
        'codex',
        path.join(appsDir, 'ChatGPT.app/Contents/Resources/codex-cli/bin/codex'),
        path.join(homeDir, '.npm-global/bin/codex'),
        path.join(homeDir, '.local/bin/codex'),
        '/opt/homebrew/bin/codex',
        '/usr/local/bin/codex',
      ],
      isolatedRoots,
    ),
    resolveBinary(
      [
        'claude',
        path.join(homeDir, '.npm-global/bin/claude'),
        path.join(homeDir, '.local/bin/claude'),
        '/opt/homebrew/bin/claude',
        '/usr/local/bin/claude',
      ],
      isolatedRoots,
    ),
    resolveBinary(
      [
        'gemini',
        path.join(homeDir, '.npm-global/bin/gemini'),
        path.join(homeDir, '.local/bin/gemini'),
        '/opt/homebrew/bin/gemini',
        '/usr/local/bin/gemini',
      ],
      isolatedRoots,
    ),
    resolveBinary(['lms', path.join(homeDir, '.lmstudio/bin/lms')], isolatedRoots),
    resolveBinary(['ollama', '/opt/homebrew/bin/ollama', '/usr/local/bin/ollama'], isolatedRoots),
    skipNet
      ? Promise.resolve(null)
      : fetchJsonWithTimeout<{ models?: Array<{ name: string }> }>(
          'http://127.0.0.1:11434/api/tags',
        ),
  ]);

  const [
    agyVer,
    wbVer,
    wbModels,
    dshVer,
    doubaoVer,
    doubaoModels,
    codexVer,
    claudeVer,
    geminiVer,
    lmModels,
  ] = await Promise.all([
    agyBin ? readVersion(agyBin) : Promise.resolve(undefined),
    wbBin ? readVersion(wbBin) : Promise.resolve(undefined),
    wbBin && !skipNet
      ? listWorkBuddyModels(wbBin)
      : Promise.resolve(DEFAULT_WORKBUDDY_MODELS),
    dshBin ? readVersion(dshBin) : Promise.resolve(undefined),
    doubaoBin ? readVersion(doubaoBin) : Promise.resolve(undefined),
    doubaoBin && !skipNet && !options.isolatedScan
      ? listDoubaoCliModels(doubaoBin)
      : Promise.resolve(DEFAULT_DOUBAO_CLI_MODELS),
    codexBin ? readVersion(codexBin) : Promise.resolve(undefined),
    claudeBin ? readVersion(claudeBin) : Promise.resolve(undefined),
    geminiBin ? readVersion(geminiBin) : Promise.resolve(undefined),
    listLmStudioLocalModels(lmsBin, skipNet),
  ]);
  const agyModels = GROUPED_DEFAULT_AGY_MODELS;

  const items: DiscoveredSoftware[] = [];

  // 1. Antigravity
  items.push({
    id: 'antigravity',
    name: 'Antigravity',
    avatar: 'AG',
    category: agyBin ? 'ready_cli' : 'installable_cli',
    providerType: 'antigravity',
    authMode: 'cli',
    installed: Boolean(agyBin || appExists('Antigravity.app')),
    ready: Boolean(agyBin),
    binaryPath: agyBin || undefined,
    appPath: appExists('Antigravity.app'),
    version: agyVer,
    defaultKind: 'agent',
    defaultModelId: agyModels[0]?.id || 'gemini-4-neon',
    defaultReasoningEffort: agyModels[0]?.defaultEffort || 'high',
    availableModels: agyModels,
    defaultPermissionTier: 'ask_high_risk',
    defaultSystemPrompt:
      '你是全栈开发工程师，擅长在本地项目目录中修改代码、运行测试并输出清晰的变更说明。',
    statusMessage: agyBin
      ? `已检测到 agy CLI${agyVer ? ` (${agyVer})` : ''}，支持 ${agyModels.length} 个模型，免 API Key`
      : '未检测到 agy CLI，安装并登录后即可免 API Key 接入',
    installHint: 'agy login',
  });

  // 1b. Background Silent Gemini via signed-in agy CLI (Zero Popups, Zero API Key)
  if (agyBin) {
    const geminiOnlyModels = agyModels.filter((m) =>
      m.id.toLowerCase().includes('gemini'),
    );
    items.push({
      id: 'gemini_agy',
      name: 'Gemini (后台免密)',
      avatar: 'GM',
      category: 'ready_cli',
      providerType: 'antigravity',
      authMode: 'cli',
      installed: true,
      ready: true,
      binaryPath: agyBin,
      appPath: appExists('Antigravity.app'),
      version: agyVer,
      defaultKind: 'chat',
      defaultModelId: geminiOnlyModels[0]?.id || 'gemini-4-neon',
      defaultReasoningEffort: geminiOnlyModels[0]?.defaultEffort || 'high',
      availableModels:
        geminiOnlyModels.length > 0 ? geminiOnlyModels : agyModels,
      defaultPermissionTier: 'read_only',
      defaultSystemPrompt:
        '你是 Gemini 技术问答与方案顾问，回答清晰准确、重点突出，仅做纯问答与分析，不修改本地文件。',
      statusMessage:
        '复用本机 Antigravity Google 账号后台静默流式直连 Gemini，绝不弹外部窗口、免 API Key',
    });
  }

  // 2. WorkBuddy CLI (Native stream-json CLI bundled in WorkBuddy.app)
  const wbApp = appExists('WorkBuddy.app');
  if (wbBin) {
    items.push({
      id: 'workbuddy',
      name: 'WorkBuddy CLI',
      avatar: 'WB',
      category: 'ready_cli',
      providerType: 'workbuddy',
      authMode: 'cli',
      installed: true,
      ready: true,
      binaryPath: wbBin,
      appPath: wbApp,
      version: wbVer,
      defaultKind: 'agent',
      defaultModelId: wbModels[0]?.id || 'auto',
      availableModels: wbModels,
      defaultPermissionTier: 'ask_high_risk',
      defaultSystemPrompt:
        '你是基于 WorkBuddy 的全场景工程与办公协同 Agent，擅长文件读写、代码重构与自动化任务执行。',
      statusMessage: `已检测到 WorkBuddy 原生 CLI${wbVer ? ` (v${wbVer})` : ''}，支持 ${wbModels.length} 个模型，免 API Key 全自动流式`,
    });
  } else if (wbApp) {
    items.push({
      id: 'workbuddy_desktop',
      name: 'WorkBuddy (桌面端桥接)',
      avatar: 'WB',
      category: 'ready_desktop_bridge',
      providerType: 'desktop_bridge',
      authMode: 'desktop_bridge',
      installed: true,
      ready: true,
      appName: 'WorkBuddy',
      appPath: wbApp,
      defaultKind: 'chat',
      defaultModelId: 'workbuddy-desktop',
      availableModels: [{ id: 'workbuddy-desktop', name: 'WorkBuddy 桌面端' }],
      defaultPermissionTier: 'read_only',
      defaultSystemPrompt:
        '通过 WorkBuddy 桌面客户端处理协同任务并回流成果到 WeAgent。',
      statusMessage: '已检测到本机 WorkBuddy.app，支持免 API Key 桌面协作桥接',
    });
  }

  // 3. DeepSeek Harness
  const dshApp = appExists('DeepSeek Harness.app');
  const dshDir = path.join(homeDir, '.dsh');
  const dshHasDir = fs.existsSync(dshDir);
  const dshModels = listDeepSeekHarnessModels(homeDir);
  items.push({
    id: 'deepseek_harness',
    name: 'DeepSeek Harness',
    avatar: 'DS',
    category: dshBin ? 'ready_cli' : 'installable_cli',
    providerType: 'deepseek_harness',
    authMode: 'cli',
    installed: Boolean(dshBin || dshApp),
    ready: Boolean(dshBin),
    binaryPath: dshBin || undefined,
    appPath: dshApp,
    version: dshVer,
    defaultKind: 'agent',
    defaultModelId: 'deepseek-flash',
    availableModels: dshModels,
    defaultPermissionTier: 'ask_high_risk',
    defaultSystemPrompt:
      '你是基于 DeepSeek Harness 的工程 Agent，按要求在绑定目录中执行编码与检查任务。',
    detectedConfigDir: dshHasDir ? dshDir : undefined,
    statusMessage: dshBin
      ? `已检测到 DeepSeek Harness CLI (dsh${dshVer ? ` ${dshVer}` : ''})，已读取 ${dshModels.length} 个可用模型，免 API Key`
      : '未检测到 DeepSeek Harness（dsh）',
    installHint: '安装 DeepSeek Harness Desktop 即可自动附带 dsh CLI',
  });

  // 4. LM Studio
  const lmsApp = appExists('LM Studio.app');
  if (lmsApp || lmsBin || lmModels.length > 0) {
    items.push({
      id: 'lm_studio',
      name: 'LM Studio (本地模型)',
      avatar: 'LM',
      category: 'ready_cli',
      providerType: 'openai_compat',
      authMode: 'local_server',
      providerPreset: 'lm_studio',
      installed: true,
      ready: true,
      binaryPath: lmsBin || undefined,
      appPath: lmsApp,
      baseURL: 'http://127.0.0.1:1234/v1',
      defaultKind: 'chat',
      defaultModelId: lmModels[0]?.id || 'local-model',
      availableModels: lmModels,
      defaultPermissionTier: 'read_only',
      defaultSystemPrompt: '你是运行在本地 LM Studio 上的离线 AI 助手。',
      statusMessage:
        lmModels.length > 0
          ? `已检测到 ${lmModels.length} 个本机 LM Studio 模型（127.0.0.1:1234），免 API Key`
          : '已安装 LM Studio，开启 Local Server (1234 端口) 后即可免 API Key 对话',
    });
  }

  // 5. Ollama
  const ollamaModels = (ollamaTagsRes?.models || []).map((m) => ({
    id: m.name,
    name: m.name,
  }));
  items.push({
    id: 'ollama',
    name: 'Ollama (本地模型)',
    avatar: 'OL',
    category: ollamaBin || ollamaModels.length > 0 ? 'ready_cli' : 'installable_cli',
    providerType: 'openai_compat',
    authMode: 'local_server',
    providerPreset: 'ollama',
    installed: Boolean(ollamaBin || ollamaModels.length > 0),
    ready: Boolean(ollamaBin || ollamaModels.length > 0),
    binaryPath: ollamaBin || undefined,
    baseURL: 'http://127.0.0.1:11434/v1',
    defaultKind: 'chat',
    defaultModelId: ollamaModels[0]?.id || 'llama3.1',
    availableModels: ollamaModels,
    defaultPermissionTier: 'read_only',
    defaultSystemPrompt: '你是运行在本地 Ollama 上的离线 AI 助手。',
    statusMessage:
      ollamaModels.length > 0
        ? `Ollama 运行中，已检测到 ${ollamaModels.length} 个本地模型，免 API Key`
        : ollamaBin
          ? '已安装 Ollama，启动 ollama serve 后即可免 API Key 对话'
          : '未安装 Ollama，安装后可离线运行开源大模型（免 API Key）',
    installHint: 'brew install ollama && ollama serve',
  });

  // 6. Doubao Official CLI (@bytedance/doubao-cli)
  items.push({
    id: 'doubao_cli',
    name: '豆包 CLI (Doubao CLI)',
    avatar: '豆',
    category: doubaoBin ? 'ready_cli' : 'installable_cli',
    providerType: 'doubao_cli',
    authMode: 'cli',
    installed: Boolean(doubaoBin),
    ready: Boolean(doubaoBin),
    binaryPath: doubaoBin || undefined,
    version: doubaoVer,
    defaultKind: 'agent',
    defaultModelId: doubaoModels[0]?.id || DEFAULT_DOUBAO_CLI_MODELS[0]!.id,
    defaultReasoningEffort:
      doubaoModels[0]?.defaultEffort ||
      DEFAULT_DOUBAO_CLI_MODELS[0]?.defaultEffort ||
      'medium',
    availableModels: doubaoModels,
    defaultPermissionTier: 'ask_high_risk',
    defaultSystemPrompt:
      '你是基于豆包官方 CLI 的编程与效率助手，擅长代码生成、脚本处理与方案分析。',
    statusMessage: doubaoBin
      ? `已检测到豆包官方 CLI${doubaoVer ? ` (${doubaoVer})` : ''}，支持 ${doubaoModels.length} 个模型，免 API Key 全自动流式交互`
      : '未安装豆包官方 CLI（@bytedance/doubao-cli），安装并执行 doubao login 即可全自动流式直连',
    installHint:
      'npm install -g @bytedance/doubao-cli --foreground-scripts && doubao login',
  });

  // 7. Codex CLI
  const codexDir = path.join(homeDir, '.codex');
  const codexDirExists = fs.existsSync(codexDir);
  const codexModels = listCodexCachedModels(homeDir);
  items.push({
    id: 'codex',
    name: 'Codex CLI',
    avatar: 'CX',
    category: codexBin ? 'ready_cli' : 'installable_cli',
    providerType: 'codex',
    authMode: 'cli',
    installed: Boolean(codexBin || codexDirExists),
    ready: Boolean(codexBin),
    binaryPath: codexBin || undefined,
    version: codexVer,
    defaultKind: 'agent',
    defaultModelId: codexModels[0]?.id || 'gpt-5-codex',
    defaultReasoningEffort: codexModels[0]?.defaultEffort || 'medium',
    availableModels: codexModels,
    defaultPermissionTier: 'ask_high_risk',
    defaultSystemPrompt:
      '你是 OpenAI Codex 工程开发专家，擅长高质量代码实现、重构与单元测试。',
    detectedConfigDir: codexDirExists ? codexDir : undefined,
    statusMessage: codexBin
      ? `已检测到 codex CLI${codexVer ? ` (${codexVer})` : ''}，可直接复用 ChatGPT 订阅免 API Key`
      : codexDirExists
        ? '检测到本机 ~/.codex 登录/模型缓存，但 PATH 中未找到 codex CLI，安装或指定路径即可免 API Key 使用'
        : '未安装 codex CLI，安装并登录后可免 API Key 接入',
    installHint: 'npm i -g @openai/codex && codex login',
  });

  // 8. Claude Code CLI
  const claudeDir = path.join(homeDir, '.claude');
  const claudeDirExists = fs.existsSync(claudeDir);
  items.push({
    id: 'claude',
    name: 'Claude Code CLI',
    avatar: 'CC',
    category: claudeBin ? 'ready_cli' : 'installable_cli',
    providerType: 'claude',
    authMode: 'cli',
    installed: Boolean(claudeBin || claudeDirExists),
    ready: Boolean(claudeBin),
    binaryPath: claudeBin || undefined,
    version: claudeVer,
    defaultKind: 'agent',
    defaultModelId: 'claude-sonnet-4-5',
    availableModels: [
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
    ],
    defaultPermissionTier: 'ask_high_risk',
    defaultSystemPrompt:
      '你是 Claude Code 资深软件工程师，善于理解大型代码库并精准落地修改。',
    detectedConfigDir: claudeDirExists ? claudeDir : undefined,
    statusMessage: claudeBin
      ? `已检测到 claude CLI${claudeVer ? ` (${claudeVer})` : ''}，可复用 Claude 订阅免 API Key`
      : '未安装 claude CLI，安装并登录后可免 API Key 接入',
    installHint: 'npm i -g @anthropic-ai/claude-code && claude',
  });

  // 9. Gemini CLI
  items.push({
    id: 'gemini_cli',
    name: 'Gemini CLI',
    avatar: 'GM',
    category: geminiBin ? 'ready_cli' : 'installable_cli',
    providerType: 'gemini',
    authMode: 'cli',
    installed: Boolean(geminiBin),
    ready: Boolean(geminiBin),
    binaryPath: geminiBin || undefined,
    version: geminiVer,
    defaultKind: 'chat',
    defaultModelId: 'gemini-2.5-pro',
    availableModels: [
      {
        id: 'gemini-2.5-pro',
        name: 'Gemini 2.5 Pro',
        supportedEfforts: ['minimal', 'low', 'medium', 'high'],
        defaultEffort: 'default',
      },
      {
        id: 'gemini-2.5-flash',
        name: 'Gemini 2.5 Flash',
        supportedEfforts: ['minimal', 'low', 'medium', 'high'],
        defaultEffort: 'default',
      },
    ],
    defaultPermissionTier: 'read_only',
    defaultSystemPrompt: '你是 Gemini 技术顾问，回答条理清晰、直击重点。',
    statusMessage: geminiBin
      ? `已检测到 gemini CLI${geminiVer ? ` (${geminiVer})` : ''}；注：个人账号 Google Code Assist CLI 已迁移至 Antigravity，仅企业/GCP 账号（GOOGLE_CLOUD_PROJECT）或 GEMINI_API_KEY 可用`
      : 'Google 已下线个人版 Gemini CLI 登录：个人账号请直接用「Gemini (后台免密)」(Antigravity) 或「Gemini 官方 SDK + AI Studio API Key」',
    installHint:
      '个人免密请使用「Gemini (后台免密)」，独立配额请使用「Gemini 官方 SDK」填入 AI Studio API Key',
  });

  // 10. Installed Desktop App Bridges (Zero API Key)
  const doubaoApp = appExists('Doubao.app');
  if (doubaoApp) {
    items.push({
      id: 'doubao_desktop',
      name: '豆包 / 豆包工作 (桌面端桥接)',
      avatar: '豆',
      category: 'ready_desktop_bridge',
      providerType: 'desktop_bridge',
      authMode: 'desktop_bridge',
      installed: true,
      ready: true,
      appName: 'Doubao',
      appPath: doubaoApp,
      defaultKind: 'chat',
      defaultModelId: 'doubao-desktop-work',
      availableModels: [
        { id: 'doubao-desktop-work', name: '豆包桌面端（含豆包工作模式）' },
      ],
      defaultPermissionTier: 'read_only',
      defaultSystemPrompt:
        '使用本机豆包客户端 / 豆包工作进行方案梳理、搜索或桌面任务协作，完成后回流结果到 WeAgent。',
      supportsArkApiSwitch: true,
      statusMessage:
        '⚠️ 发送消息时会唤起本机 Doubao.app 窗口，需手动复制结果回流（如需全自动后台流式请在当前弹窗上方安装 @bytedance/doubao-cli 或使用火山方舟 API）',
    });
  }

  const chatgptApp = appExists('ChatGPT.app');
  if (chatgptApp) {
    items.push({
      id: 'chatgpt_desktop',
      name: 'ChatGPT 桌面端 (桥接)',
      avatar: 'GP',
      category: 'ready_desktop_bridge',
      providerType: 'desktop_bridge',
      authMode: 'desktop_bridge',
      installed: true,
      ready: true,
      appName: 'ChatGPT',
      appPath: chatgptApp,
      defaultKind: 'chat',
      defaultModelId: 'chatgpt-desktop',
      availableModels: [{ id: 'chatgpt-desktop', name: 'ChatGPT 桌面端' }],
      defaultPermissionTier: 'read_only',
      defaultSystemPrompt: '通过本机 ChatGPT.app 协同问答并回流结果到 WeAgent。',
      statusMessage: '⚠️ 发送消息时会唤起本机 ChatGPT.app 窗口，需手动复制结果回流',
    });
  }

  const geminiApp = appExists('Gemini.app');
  if (geminiApp) {
    items.push({
      id: 'gemini_desktop',
      name: 'Gemini 桌面端 (桥接)',
      avatar: 'GD',
      category: 'ready_desktop_bridge',
      providerType: 'desktop_bridge',
      authMode: 'desktop_bridge',
      installed: true,
      ready: true,
      appName: 'Gemini',
      appPath: geminiApp,
      defaultKind: 'chat',
      defaultModelId: 'gemini-desktop',
      availableModels: [{ id: 'gemini-desktop', name: 'Gemini 桌面端' }],
      defaultPermissionTier: 'read_only',
      defaultSystemPrompt: '通过本机 Gemini.app 协同问答并回流结果到 WeAgent。',
      statusMessage: '⚠️ 发送消息时会唤起本机 Gemini.app 窗口（推荐优先使用主区的「Gemini (后台免密)」）',
    });
  }

  return items;
}
