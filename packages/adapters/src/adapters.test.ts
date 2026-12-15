import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkAllCliAuthStatuses,
  parseDoubaoAuthStatus,
  parseDoubaoServiceStatus,
} from './auth-status.js';
import {
  GROUPED_DEFAULT_AGY_MODELS,
  isWeAgentHubToolCall,
} from './antigravity/acp-adapter.js';
import {
  buildClaudeAllowedTools,
  buildClaudeArgs,
  parseClaudeEventLine,
} from './claude/claude-adapter.js';
import { runDetachedCliProcess } from './cli-process.js';
import {
  buildCodexExecArgs,
  isCodexStaleSessionError,
  listCodexCachedModels,
  parseCodexEventLine,
} from './codex/codex-adapter.js';
import {
  buildDshMcpPatchYaml,
  buildDshModelPatchYaml,
  listDeepSeekHarnessModels,
  mapTierToDshFlags,
  parseDshEventLine,
  parseDshPatchModels,
  resolveDshDefaultProvider,
} from './deepseek-harness/dsh-adapter.js';
import { scanLocalAiSoftware } from './discovery.js';
import {
  buildDoubaoExecArgs,
  classifyDoubaoFailure,
  DoubaoCliAdapter,
  isDoubaoStaleSessionError,
  parseDoubaoEventLine,
  parseDoubaoModelListOutput,
  resolveDoubaoCliPath,
} from './doubao/doubao-cli-adapter.js';
import {
  buildGeminiCliArgs,
  sanitizeGeminiToolName,
} from './gemini/gemini-adapter.js';
import {
  buildWorkBuddyAllowedTools,
  buildWorkBuddyArgs,
  buildWorkBuddyEnv,
  isWorkBuddyStaleSessionError,
  parseWorkBuddyEventLine,
  parseWorkBuddyHelpModels,
  resolveWorkBuddyCliPath,
  WorkBuddyCliAdapter,
} from './workbuddy/workbuddy-adapter.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('local AI discovery, dynamic models & NDJSON parsers', () => {
  it('discovers WorkBuddy CLI, DeepSeek Harness, LM Studio, Doubao bridge, and installable Doubao/Codex CLIs', async () => {
    const appsDir = makeTempDir('weagent-apps-');
    const homeDir = makeTempDir('weagent-home-');

    fs.mkdirSync(path.join(appsDir, 'Doubao.app'));
    fs.mkdirSync(path.join(appsDir, 'LM Studio.app'));

    const wbMjs = path.join(
      appsDir,
      'WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/dist/codebuddy-lite-wb.mjs',
    );
    fs.mkdirSync(path.dirname(wbMjs), { recursive: true });
    fs.writeFileSync(wbMjs, 'console.log("2.181.0");\n');

    const dshBin = path.join(
      appsDir,
      'DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh',
    );
    fs.mkdirSync(path.dirname(dshBin), { recursive: true });
    fs.writeFileSync(dshBin, '#!/bin/sh\necho "0.2.2-rc.5"\n', { mode: 0o755 });

    const codexBundledBin = path.join(
      appsDir,
      'ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    );
    fs.mkdirSync(path.dirname(codexBundledBin), { recursive: true });
    fs.writeFileSync(codexBundledBin, '#!/bin/sh\necho "codex-cli 0.171.0"\n', {
      mode: 0o755,
    });

    const agyLocalBin = path.join(homeDir, '.local/bin/agy');
    fs.mkdirSync(path.dirname(agyLocalBin), { recursive: true });
    fs.writeFileSync(agyLocalBin, '#!/bin/sh\necho "1.5.29"\n', { mode: 0o755 });

    fs.mkdirSync(path.join(homeDir, '.codex'));

    const results = await scanLocalAiSoftware({
      applicationsDir: appsDir,
      homeDir,
      skipNetworkProbes: true,
      isolatedScan: true,
    });

    const wb = results.find((r) => r.id === 'workbuddy');
    expect(wb?.ready).toBe(true);
    expect(wb?.category).toBe('ready_cli');
    expect(wb?.providerType).toBe('workbuddy');
    expect(wb?.binaryPath).toBe(wbMjs);

    const dsh = results.find((r) => r.id === 'deepseek_harness');
    expect(dsh?.ready).toBe(true);
    expect(dsh?.category).toBe('ready_cli');
    expect(dsh?.binaryPath).toBe(dshBin);
    expect(dsh?.availableModels.length).toBeGreaterThan(0);

    const doubaoCli = results.find((r) => r.id === 'doubao_cli');
    expect(doubaoCli?.providerType).toBe('doubao_cli');
    expect(doubaoCli?.category).toBe('installable_cli');

    const doubaoApp = results.find((r) => r.id === 'doubao_desktop');
    expect(doubaoApp?.ready).toBe(true);
    expect(doubaoApp?.category).toBe('ready_desktop_bridge');
    expect(doubaoApp?.supportsArkApiSwitch).toBe(true);

    const lm = results.find((r) => r.id === 'lm_studio');
    expect(lm?.ready).toBe(true);
    expect(lm?.authMode).toBe('local_server');

    const codex = results.find((r) => r.id === 'codex');
    expect(codex?.ready).toBe(true);
    expect(codex?.category).toBe('ready_cli');
    expect(codex?.binaryPath).toBe(codexBundledBin);
    expect(codex?.detectedConfigDir).toBe(path.join(homeDir, '.codex'));

    const geminiAgy = results.find((r) => r.id === 'gemini_agy');
    expect(geminiAgy?.ready).toBe(true);
    expect(geminiAgy?.category).toBe('ready_cli');
    expect(geminiAgy?.providerType).toBe('antigravity');
    expect(geminiAgy?.defaultKind).toBe('chat');
    expect(geminiAgy?.defaultPermissionTier).toBe('read_only');
  });

  it('parses DeepSeek Harness cordis.patch.yml models while ignoring plugin IDs', () => {
    const sampleYaml = `
- id: ui-chat
  name: "@deepseek-ai/dsh-client-ui-chat"
  config:
    transcriptView: standard
- id: deepseek-v4.1-flash
  name: DeepSeek-V4.1-Flash
  contextWindow: 1000000
- id: glm-5.4
  name: GLM-5.4
  contextWindow: 1000000
`;
    const parsed = parseDshPatchModels(sampleYaml);
    expect(parsed).toEqual([
      {
        id: 'deepseek-v4.1-flash',
        name: 'DeepSeek-V4.1-Flash',
        supportedEfforts: ['low', 'medium', 'high'],
        defaultEffort: 'default',
      },
      {
        id: 'glm-5.4',
        name: 'GLM-5.4',
        supportedEfforts: ['low', 'medium', 'high'],
        defaultEffort: 'default',
      },
    ]);

    const tmpHome = makeTempDir('weagent-dsh-home-');
    const patchPath = path.join(
      tmpHome,
      '.dsh/profiles/desktop/cordis.patch.yml',
    );
    fs.mkdirSync(path.dirname(patchPath), { recursive: true });
    fs.writeFileSync(patchPath, sampleYaml);
    const allModels = listDeepSeekHarnessModels(tmpHome);
    expect(allModels.some((m) => m.id === 'glm-5.4')).toBe(true);
    expect(allModels.some((m) => m.id === 'deepseek-chat')).toBe(true);
  });

  it('parses WorkBuddy help models and WorkBuddy/Doubao/DSH/Codex/Claude NDJSON events', () => {
    const helpOut =
      '  --model <model>   Currently supported: (auto, glm-5v-turbo, kimi-k2.5, deepseek-v3-2-volc)';
    const wbModels = parseWorkBuddyHelpModels(helpOut);
    expect(wbModels.map((m) => m.id)).toEqual([
      'auto',
      'glm-5v-turbo',
      'kimi-k2.5',
      'deepseek-v3-2-volc',
    ]);

    const wbInit = parseWorkBuddyEventLine(
      '{"type":"system","subtype":"init","session_id":"wb_sess_1"}',
    );
    expect(wbInit?.sessionId).toBe('wb_sess_1');

    const wbErr = parseWorkBuddyEventLine(
      '{"type":"result","is_error":true,"errors":["Authentication required"]}',
    );
    expect(wbErr?.isError).toBe(true);
    expect(wbErr?.errors).toEqual(['Authentication required']);

    expect(
      parseDoubaoEventLine(
        '{"type":"text","session_id":"db_1","delta":"hello doubao"}',
      ),
    ).toMatchObject({ sessionId: 'db_1', textDelta: 'hello doubao' });

    expect(
      parseDshEventLine(
        '{"type":"session","sessionId":"session-123","cwd":"/tmp"}',
      )?.sessionId,
    ).toBe('session-123');

    expect(
      parseCodexEventLine('{"type":"thread.started","thread_id":"th_99"}')
        ?.sessionId,
    ).toBe('th_99');

    const claudeEv = parseClaudeEventLine(
      '{"type":"assistant","session_id":"cc_1","message":{"content":[{"type":"thinking","thinking":"hmm"},{"type":"text","text":"claude ok"}]}}',
    );
    expect(claudeEv?.sessionId).toBe('cc_1');
    expect(claudeEv?.thinkingDeltas).toEqual(['hmm']);
    expect(claudeEv?.textDeltas).toEqual(['claude ok']);
  });

  it('groups Antigravity effort variants, reads Codex supported efforts, and passes effort flags', () => {
    const neon = GROUPED_DEFAULT_AGY_MODELS.find((m) => m.id === 'gemini-4-neon');
    expect(neon?.supportedEfforts).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(neon?.effortVariantIds?.xhigh).toBe('gemini-4-neon-xhigh');

    const tmpCodexHome = makeTempDir('weagent-codex-home-');
    fs.mkdirSync(path.join(tmpCodexHome, '.codex'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpCodexHome, '.codex/models_cache.json'),
      JSON.stringify({
        models: [
          {
            slug: 'gpt-5.6-terra',
            display_name: 'GPT-5.6 Terra',
            default_reasoning_level: 'medium',
            supported_reasoning_levels: [
              { effort: 'low' },
              { effort: 'medium' },
              { effort: 'high' },
              { effort: 'xhigh' },
            ],
          },
        ],
      }),
    );

    const codexModels = listCodexCachedModels(tmpCodexHome);
    expect(codexModels[0]).toMatchObject({
      id: 'gpt-5.6-terra',
      name: 'GPT-5.6 Terra',
      supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'medium',
    });

    const args = buildCodexExecArgs({
      runId: 'run_1',
      chatId: 'chat_1',
      messageId: 'msg_1',
      agentProfile: {
        id: 'agent_1',
        name: 'Codex',
        avatar: 'CX',
        kind: 'agent',
        providerType: 'codex',
        modelId: 'gpt-5.6-terra',
        systemPrompt: '',
        permissionTier: 'ask_high_risk',
        handoffRequiresApproval: false,
        config: { reasoningEffort: 'xhigh' },
        createdAt: 0,
      },
      effectiveTier: 'ask_high_risk',
      cwd: '/tmp',
      externalSessionId: null,
      prompt: 'hi',
      history: [],
      apiKey: null,
      resolvedPlugins: {
        mcpServers: [
          {
            pluginId: 'builtin_agent_hub',
            name: 'agent-hub',
            trustPolicy: 'always_allow',
            transport: 'http',
            url: 'http://127.0.0.1:4789/mcp/agent-hub?chatId=chat_1&agentId=agent_1',
          },
        ],
        skillsPromptAppend: '',
        fingerprint: 'none',
      },
      signal: new AbortController().signal,
      emit: () => {},
      requestApproval: async () => 'approved',
      requestExternalHandoff: async () => ({ action: 'complete' }),
    });
    expect(args).toContain('-m');
    expect(args).toContain('gpt-5.6-terra');
    expect(args).toContain('-c');
    expect(args).toContain('model_reasoning_effort=xhigh');
    expect(args).toContain(
      'mcp_servers.agent_hub.url="http://127.0.0.1:4789/mcp/agent-hub?chatId=chat_1&agentId=agent_1"',
    );
  });

  it('always emits required provider in DSH model patch YAML and sets WorkBuddy config dir', () => {
    const yaml = buildDshModelPatchYaml({
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      reasoningEffort: 'high',
    });
    expect(yaml).toContain('provider: "deepseek-official"');
    expect(yaml).toContain('model: "deepseek-flash"');
    expect(yaml).toContain('reasoningEffort: "high"');

    const yamlDefault = buildDshModelPatchYaml({
      provider: 'deepseek-official',
      model: 'deepseek-chat',
      reasoningEffort: 'default',
    });
    expect(yamlDefault).not.toContain('reasoningEffort');

    const tmpDshHome = makeTempDir('weagent-dsh-prov-');
    const customPatch = path.join(tmpDshHome, 'custom.yml');
    fs.writeFileSync(
      customPatch,
      `- id: agent-default-model\n  config:\n    provider: workbuddy\n    model: deepseek-v4.1-flash\n`,
    );
    expect(resolveDshDefaultProvider('headless', customPatch, tmpDshHome)).toBe(
      'workbuddy',
    );
    expect(resolveDshDefaultProvider('headless', undefined, tmpDshHome)).toBe(
      'deepseek-official',
    );

    const tmpWbHome = makeTempDir('weagent-wb-home-');
    fs.mkdirSync(path.join(tmpWbHome, '.workbuddy'));
    const standaloneBin = path.join(tmpWbHome, '.npm-global/bin/codebuddy');
    fs.mkdirSync(path.dirname(standaloneBin), { recursive: true });
    fs.writeFileSync(standaloneBin, '#!/bin/sh\necho "2.181.0"\n', {
      mode: 0o755,
    });
    expect(resolveWorkBuddyCliPath(undefined, tmpWbHome)).toBe(standaloneBin);
    expect(resolveWorkBuddyCliPath('/custom/codebuddy', tmpWbHome)).toBe(
      '/custom/codebuddy',
    );

    const wbEnv = buildWorkBuddyEnv({});
    expect(wbEnv.CODEBUDDY_CONFIG_DIR).toBeUndefined();

    const preservedEnv = buildWorkBuddyEnv({
      CODEBUDDY_CONFIG_DIR: '/custom/dir',
    });
    expect(preservedEnv.CODEBUDDY_CONFIG_DIR).toBe('/custom/dir');
  });

  it('kills entire detached CLI process tree including grandchild processes on abort', async () => {
    const ctrl = new AbortController();
    let grandchildPid: number | null = null;

    const procPromise = runDetachedCliProcess({
      command: '/bin/sh',
      args: ['-c', 'sleep 30 & echo $!; wait'],
      cwd: os.tmpdir(),
      signal: ctrl.signal,
      onStdoutLine: (line) => {
        const parsed = Number(line.trim());
        if (Number.isFinite(parsed) && parsed > 0) {
          grandchildPid = parsed;
        }
      },
    });

    const deadline = Date.now() + 3000;
    while (grandchildPid === null && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(grandchildPid).toBeGreaterThan(0);

    ctrl.abort();
    const res = await procPromise;
    expect(res.aborted).toBe(true);

    // Give kernel a brief tick to reap process group after SIGTERM
    await new Promise((r) => setTimeout(r, 150));
    let stillAlive = false;
    try {
      process.kill(grandchildPid!, 0);
      stillAlive = true;
    } catch {
      stillAlive = false;
    }
    expect(stillAlive).toBe(false);
  });

  it('parses doubao v2.40 model list, stream-json events, [cli-chat] logs, and builds stdin args', () => {
    const modelRaw = [
      '[cli-chat] {"level":"info","eventName":"cli_task_started"}',
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: {
          type: 'model_list',
          models: [
            {
              id: '9',
              name: 'Auto',
              is_default: false,
              efforts: ['low', 'medium', 'high'],
              default_effort: 'medium',
            },
            {
              id: 'seed-lite-7b',
              name: '豆包 2.1 Lite',
              is_default: true,
              efforts: ['low', 'medium', 'high'],
              default_effort: 'medium',
            },
            {
              id: 'person-deepseek-v4-1-flash-261017',
              name: 'DeepSeek V4.1 Flash',
              is_default: false,
              efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
              default_effort: 'high',
            },
          ],
        },
      }),
    ].join('\n');

    const models = parseDoubaoModelListOutput(modelRaw);
    expect(models.map((m) => m.id)).toEqual([
      'seed-lite-7b',
      '9',
      'person-deepseek-v4-1-flash-261017',
    ]);
    expect(models[2]).toMatchObject({
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high',
    });

    expect(
      parseDoubaoEventLine('[cli-chat] {"level":"info","eventName":"SSE_ACK"}'),
    ).toEqual({ ignore: true });

    expect(
      parseDoubaoEventLine('{"type":"system","subtype":"init","session_id":"38460046183102466"}'),
    ).toMatchObject({ sessionId: '38460046183102466' });

    expect(
      parseDoubaoEventLine(
        '{"type":"stream_event","session_id":"3846","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"OK"}}}',
      ),
    ).toMatchObject({ sessionId: '3846', textDelta: 'OK' });

    expect(
      parseDoubaoEventLine(
        '{"type":"stream_event","session_id":"3846","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"plan"}}}',
      ),
    ).toMatchObject({ sessionId: '3846', thinkingDelta: 'plan' });

    expect(
      parseDoubaoEventLine(
        '{"type":"assistant","session_id":"3846","message":{"role":"assistant","content":[{"type":"text","text":"OK"}]}}',
      ),
    ).toMatchObject({ sessionId: '3846', assistantText: 'OK' });

    expect(
      parseDoubaoEventLine(
        '{"type":"result","subtype":"success","is_error":false,"session_id":"3846","result":{"type":"text","content":"OK"}}',
      ),
    ).toMatchObject({ sessionId: '3846', resultText: 'OK' });

    const tmpDbHome = makeTempDir('weagent-doubao-bin-');
    const fakeBin = path.join(tmpDbHome, '.npm-global/bin/doubao');
    fs.mkdirSync(path.dirname(fakeBin), { recursive: true });
    fs.writeFileSync(fakeBin, '#!/bin/sh\necho "doubao 2.40.2"\n', {
      mode: 0o755,
    });
    expect(resolveDoubaoCliPath(undefined, tmpDbHome)).toBe(fakeBin);

    const execArgs = buildDoubaoExecArgs({
      runId: 'run_db_1',
      chatId: 'chat_1',
      messageId: 'msg_1',
      agentProfile: {
        id: 'agent_db',
        name: 'Doubao CLI',
        avatar: '豆',
        kind: 'agent',
        providerType: 'doubao_cli',
        modelId: 'person-deepseek-v4-1-flash-261017',
        systemPrompt: '',
        permissionTier: 'ask_high_risk',
        handoffRequiresApproval: false,
        config: { reasoningEffort: 'xhigh' },
        createdAt: 0,
      },
      effectiveTier: 'ask_high_risk',
      cwd: os.tmpdir(),
      externalSessionId: '38460046183102466',
      prompt: 'hi',
      history: [],
      apiKey: null,
      resolvedPlugins: { mcpServers: [], skills: [], skillsPromptAppend: '', fingerprint: 'none' } as never,
      signal: new AbortController().signal,
      emit: () => {},
      requestApproval: async () => 'approved',
      requestExternalHandoff: async () => ({ action: 'complete' }),
    });
    expect(execArgs).toEqual([
      '-C',
      os.tmpdir(),
      '--resume',
      '38460046183102466',
      '-p',
      '-',
      '--output-format',
      'stream-json',
      '--model',
      'person-deepseek-v4-1-flash-261017',
      '--effort',
      'xhigh',
      '--permission-mode',
      'ask_risky',
    ]);
  });

  it('parses WorkBuddy/Claude CLI error events and retries once without --resume on stale session', async () => {
    const wbErr = parseWorkBuddyEventLine(
      '{"type":"error","error":"No conversation found with session ID: 01a26f78-ce9a-7fdb-be24-0c320526f974"}',
    );
    expect(wbErr).toMatchObject({
      isError: true,
      errors: ['No conversation found with session ID: 01a26f78-ce9a-7fdb-be24-0c320526f974'],
    });
    expect(isWorkBuddyStaleSessionError(wbErr!.errors![0])).toBe(true);

    const wbResultErr = parseWorkBuddyEventLine(
      '{"type":"result","subtype":"error","is_error":true,"result":"rate limited"}',
    );
    expect(wbResultErr).toMatchObject({
      isError: true,
      errors: ['rate limited'],
    });

    const claudeErr = parseClaudeEventLine(
      '{"type":"error","error":"No conversation found with session ID: cc_old"}',
    );
    expect(claudeErr).toMatchObject({
      isError: true,
      errors: ['No conversation found with session ID: cc_old'],
    });

    // Fake WorkBuddy CLI (.mjs): fails with stale-session error when --resume is passed, succeeds cleanly when retried without --resume
    const tmpCliDir = makeTempDir('weagent-wb-retry-');
    const fakeCliPath = path.join(tmpCliDir, 'fake-wb.mjs');
    fs.writeFileSync(
      fakeCliPath,
      [
        'const args = process.argv.slice(2);',
        'const hasResume = args.includes("--resume");',
        'if (hasResume) {',
        '  console.log(JSON.stringify({ type: "error", error: "No conversation found with session ID: stale-sess-1" }));',
        '  process.exit(0);',
        '}',
        'console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "fresh-sess-2" }));',
        'console.log(JSON.stringify({ type: "assistant", session_id: "fresh-sess-2", message: { content: [{ type: "text", text: "recovered ok" }] } }));',
        'console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: "fresh-sess-2", result: "recovered ok" }));',
      ].join('\n'),
    );

    const emitted: Array<{ type: string; externalSessionId?: string; delta?: string }> = [];
    const adapter = new WorkBuddyCliAdapter({ protocol: 'stream_json' });
    const res = await adapter.runTurn({
      runId: 'run_wb_retry_1',
      chatId: 'chat_1',
      messageId: 'msg_1',
      agentProfile: {
        id: 'agent_wb',
        name: 'WorkBuddy CLI',
        avatar: 'WB',
        kind: 'agent',
        providerType: 'workbuddy',
        modelId: 'auto',
        systemPrompt: '',
        permissionTier: 'ask_high_risk',
        handoffRequiresApproval: false,
        config: { cliPath: fakeCliPath, reasoningEffort: 'default' },
        createdAt: 0,
      },
      effectiveTier: 'ask_high_risk',
      cwd: tmpCliDir,
      externalSessionId: 'stale-sess-1',
      prompt: 'hi',
      history: [],
      apiKey: null,
      resolvedPlugins: { mcpServers: [], skills: [], skillsPromptAppend: '', fingerprint: 'none' } as never,
      signal: new AbortController().signal,
      emit: (ev) => {
        emitted.push(ev as { type: string; externalSessionId?: string; delta?: string });
      },
      requestApproval: async () => 'approved',
      requestExternalHandoff: async () => ({ action: 'complete' }),
    });

    expect(res.finalText).toBe('recovered ok');
    expect(res.externalSessionId).toBe('fresh-sess-2');
    expect(
      emitted.some(
        (e) => e.type === 'session_bound' && e.externalSessionId === 'fresh-sess-2',
      ),
    ).toBe(true);
  });

  it('parses Doubao service/auth status, classifies network timeout vs logged out, and scans CLI auth offline', async () => {
    expect(
      parseDoubaoServiceStatus(
        '服务任务状态：未开启\n没有通过 --service-start 启动的服务任务。',
        '',
      ),
    ).toBe(false);
    expect(
      parseDoubaoServiceStatus('服务任务状态：运行中 pid=12345', ''),
    ).toBe(true);

    expect(
      parseDoubaoAuthStatus({
        stdout: '已登录：测试账号',
        stderr: '',
        exitCode: 0,
        hasLocalSession: true,
        serviceRunning: true,
      }),
    ).toMatchObject({
      providerType: 'doubao_cli',
      state: 'logged_in',
      serviceRunning: true,
      accountHint: '已登录：测试账号',
    });

    expect(
      parseDoubaoAuthStatus({
        stdout: '',
        stderr: 'auth_unavailable: 无法连接身份验证服务，请检查网络后重试',
        exitCode: 3,
        hasLocalSession: true,
      }),
    ).toMatchObject({
      providerType: 'doubao_cli',
      state: 'network_error',
      hasLocalSession: true,
    });

    expect(
      parseDoubaoAuthStatus({
        stdout: '',
        stderr: '',
        exitCode: null,
        timedOut: true,
        hasLocalSession: false,
      }).state,
    ).toBe('network_error');

    expect(
      parseDoubaoAuthStatus({
        stdout: '',
        stderr: '当前未登录，请先执行 doubao login',
        exitCode: 1,
        hasLocalSession: false,
      }).state,
    ).toBe('logged_out');

    expect(
      classifyDoubaoFailure(
        'auth_unavailable: 无法连接身份验证服务，请检查网络后重试',
      ),
    ).toBe('network_auth_timeout');
    expect(classifyDoubaoFailure('请先执行 doubao login')).toBe('not_logged_in');
    expect(classifyDoubaoFailure('unknown internal error')).toBe('other');

    const appsDir = makeTempDir('weagent-auth-apps-');
    const homeDir = makeTempDir('weagent-auth-home-');

    const doubaoBin = path.join(homeDir, '.npm-global/bin/doubao');
    fs.mkdirSync(path.dirname(doubaoBin), { recursive: true });
    fs.writeFileSync(doubaoBin, '#!/bin/sh\necho "2.40.2"\n', { mode: 0o755 });

    const doubaoAccount = path.join(
      homeDir,
      'Library/Application Support/doubao_cli/doubao-cli-pc-login/account',
    );
    fs.mkdirSync(path.dirname(doubaoAccount), { recursive: true });
    fs.writeFileSync(doubaoAccount, 'account-stub');

    const codexBin = path.join(
      appsDir,
      'ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    );
    fs.mkdirSync(path.dirname(codexBin), { recursive: true });
    fs.writeFileSync(codexBin, '#!/bin/sh\necho "0.1.0"\n', { mode: 0o755 });
    const codexAuth = path.join(homeDir, '.codex/auth.json');
    fs.mkdirSync(path.dirname(codexAuth), { recursive: true });
    fs.writeFileSync(codexAuth, '{}');

    const items = await checkAllCliAuthStatuses({
      homeDir,
      applicationsDir: appsDir,
      skipNetworkProbes: true,
      isolatedScan: true,
    });

    expect(items.find((i) => i.providerType === 'doubao_cli')).toMatchObject({
      installed: true,
      state: 'logged_in',
      hasLocalSession: true,
    });
    expect(items.find((i) => i.providerType === 'codex')).toMatchObject({
      installed: true,
      state: 'logged_in',
      hasLocalSession: true,
    });
  });

  it('builds WorkBuddy and Claude MCP --allowedTools args safely around variadic flags', () => {
    const mcpServers = [
      {
        pluginId: 'builtin_agent_hub',
        name: 'agent-hub',
        trustPolicy: 'always_allow' as const,
        transport: 'http' as const,
        url: 'http://127.0.0.1:4789/mcp/agent-hub?chatId=c1&agentId=a1',
      },
      {
        pluginId: 'custom_1',
        name: 'custom',
        trustPolicy: 'always_ask' as const,
        transport: 'stdio' as const,
        command: 'node',
        args: ['srv.js'],
      },
    ];

    const wbAllowed = buildWorkBuddyAllowedTools(mcpServers);
    expect(wbAllowed).toEqual([
      'ToolSearch',
      'DeferExecuteTool',
      'mcp__agent-hub',
      'mcp__agent-hub__*',
      'mcp__agent_hub',
      'mcp__agent_hub__*',
      'mcp__custom',
      'mcp__custom__*',
    ]);
    expect(buildWorkBuddyAllowedTools([])).toEqual([]);

    const wbArgs = buildWorkBuddyArgs({
      prefixArgs: ['/path/to/codebuddy-lite-wb.mjs'],
      permMode: 'acceptEdits',
      cwd: '/tmp/ws',
      tmpMcpPath: '/tmp/mcp.json',
      mcpServers,
      prompt: 'test prompt',
    });
    const addDirIdx = wbArgs.indexOf('--add-dir');
    const outFmtIdx = wbArgs.indexOf('--output-format');
    const allowedIdx = wbArgs.indexOf('--allowedTools');
    const mcpCfgIdx = wbArgs.indexOf('--mcp-config');
    expect(addDirIdx).toBeGreaterThan(-1);
    expect(addDirIdx).toBeLessThan(outFmtIdx);
    expect(allowedIdx).toBeGreaterThan(-1);
    expect(wbArgs.slice(allowedIdx + 1, mcpCfgIdx)).toEqual(wbAllowed);
    expect(mcpCfgIdx).toBe(allowedIdx + 1 + wbAllowed.length);
    expect(wbArgs[wbArgs.length - 1]).toBe('test prompt');

    const wbNoMcpArgs = buildWorkBuddyArgs({
      prefixArgs: [],
      permMode: 'acceptEdits',
      cwd: '/tmp/ws',
      mcpServers: [],
      prompt: 'plain prompt',
    });
    expect(wbNoMcpArgs).not.toContain('--allowedTools');
    expect(wbNoMcpArgs).not.toContain('--mcp-config');
    expect(wbNoMcpArgs.indexOf('--add-dir')).toBeLessThan(
      wbNoMcpArgs.indexOf('--output-format'),
    );
    expect(wbNoMcpArgs[wbNoMcpArgs.length - 1]).toBe('plain prompt');

    const ccAllowed = buildClaudeAllowedTools([mcpServers[0]!]);
    expect(ccAllowed).toEqual([
      'ToolSearch',
      'DeferExecuteTool',
      'mcp__agent-hub',
      'mcp__agent-hub__*',
      'mcp__agent_hub',
      'mcp__agent_hub__*',
    ]);
    const ccArgs = buildClaudeArgs({
      permMode: 'acceptEdits',
      prompt: 'cc prompt',
      tmpMcpPath: '/tmp/cc-mcp.json',
      mcpServers: [mcpServers[0]!],
    });
    const ccAllowedIdx = ccArgs.indexOf('--allowedTools');
    const ccMcpIdx = ccArgs.indexOf('--mcp-config');
    expect(ccAllowedIdx).toBeGreaterThan(-1);
    expect(ccArgs.slice(ccAllowedIdx + 1, ccMcpIdx)).toEqual(ccAllowed);
    expect(ccMcpIdx).toBe(ccAllowedIdx + 1 + ccAllowed.length);
  });

  it('parses Doubao tool_result events inside user messages and standalone tool_result lines', () => {
    const userWithToolResults = parseDoubaoEventLine(
      JSON.stringify({
        type: 'user',
        session_id: 'db-sess-1',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tc_1',
              content: 'ok output',
            },
            {
              type: 'tool_result',
              tool_use_id: 'tc_2',
              is_error: true,
              content: 'boom',
            },
          ],
        },
      }),
    );
    expect(userWithToolResults?.toolEnds).toEqual([
      { toolCallId: 'tc_1', status: 'completed', output: 'ok output' },
      { toolCallId: 'tc_2', status: 'failed', output: 'boom' },
    ]);
    expect(userWithToolResults?.toolEnd).toEqual({
      toolCallId: 'tc_1',
      status: 'completed',
      output: 'ok output',
    });

    const userPlainText = parseDoubaoEventLine(
      JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'text', text: 'echo' }] },
      }),
    );
    expect(userPlainText).toEqual({ ignore: true });

    const directToolResult = parseDoubaoEventLine(
      JSON.stringify({
        type: 'tool_result',
        tool_use_id: 'tc_direct',
        content: 'done',
      }),
    );
    expect(directToolResult?.toolEnd).toEqual({
      toolCallId: 'tc_direct',
      status: 'completed',
      output: 'done',
    });

    expect(isDoubaoStaleSessionError('No conversation found with session ID')).toBe(true);
    expect(isDoubaoStaleSessionError('会话不存在或已过期')).toBe(true);
  });

  it('auto-restarts Doubao service on first-event watchdog timeout and recovers on retry', async () => {
    const tmpDir = makeTempDir('weagent-db-watchdog-');
    const countFile = path.join(tmpDir, 'count.txt');
    const jsPath = path.join(tmpDir, 'fake-doubao.mjs');
    const binPath = path.join(tmpDir, 'doubao');

    fs.writeFileSync(
      jsPath,
      [
        'import fs from "node:fs";',
        `const countFile = ${JSON.stringify(countFile)};`,
        'const n = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, "utf8")) + 1 : 1;',
        'fs.writeFileSync(countFile, String(n));',
        'process.stdin.resume();',
        'if (n === 1) {',
        '  setTimeout(() => {}, 5000);',
        '} else {',
        '  console.log(JSON.stringify({ type: "system", session_id: "db-recovered-1" }));',
        '  console.log(JSON.stringify({ type: "result", is_error: false, result: "豆包恢复正常回复" }));',
        '  process.exit(0);',
        '}',
      ].join('\n'),
    );
    fs.writeFileSync(
      binPath,
      `#!/bin/sh\nexec "${process.execPath}" "${jsPath}" "$@"\n`,
      { mode: 0o755 },
    );

    let restartCalls = 0;
    const adapter = new DoubaoCliAdapter({
      protocol: 'stream_json',
      firstEventTimeoutMs: 800,
      restartService: async () => {
        restartCalls += 1;
        return { running: true, restarted: true, message: 'restarted' };
      },
    });

    const emitted: Array<{ type: string; externalSessionId?: string; delta?: string }> = [];
    const res = await adapter.runTurn({
      runId: 'run_db_1',
      chatId: 'chat_1',
      messageId: 'msg_db_1',
      agentProfile: {
        id: 'agent_db',
        name: 'Doubao',
        avatar: 'DB',
        kind: 'agent',
        providerType: 'doubao_cli',
        modelId: '9',
        systemPrompt: '',
        permissionTier: 'ask_high_risk',
        handoffRequiresApproval: false,
        config: { cliPath: binPath, reasoningEffort: 'medium' },
        createdAt: 0,
      },
      effectiveTier: 'ask_high_risk',
      cwd: tmpDir,
      externalSessionId: null,
      prompt: 'hi',
      history: [],
      apiKey: null,
      resolvedPlugins: { mcpServers: [], skills: [], skillsPromptAppend: '', fingerprint: 'none' } as never,
      signal: new AbortController().signal,
      emit: (ev) => {
        emitted.push(ev as { type: string; externalSessionId?: string; delta?: string });
      },
      requestApproval: async () => 'approved',
      requestExternalHandoff: async () => ({ action: 'complete' }),
    });

    expect(restartCalls).toBe(1);
    expect(res.finalText).toBe('豆包恢复正常回复');
    expect(res.externalSessionId).toBe('db-recovered-1');
    expect(
      emitted.some(
        (e) => e.type === 'session_bound' && e.externalSessionId === 'db-recovered-1',
      ),
    ).toBe(true);
  });

  it('fails cleanly when Doubao stalls on both initial and restarted attempts', async () => {
    const tmpDir = makeTempDir('weagent-db-hang-');
    const jsPath = path.join(tmpDir, 'hang-doubao.mjs');
    const binPath = path.join(tmpDir, 'doubao');

    fs.writeFileSync(
      jsPath,
      ['process.stdin.resume();', 'setTimeout(() => {}, 5000);'].join('\n'),
    );
    fs.writeFileSync(
      binPath,
      `#!/bin/sh\nexec "${process.execPath}" "${jsPath}" "$@"\n`,
      { mode: 0o755 },
    );

    let restartCalls = 0;
    const adapter = new DoubaoCliAdapter({
      protocol: 'stream_json',
      firstEventTimeoutMs: 150,
      restartService: async () => {
        restartCalls += 1;
        return { running: true, restarted: true, message: 'restarted' };
      },
    });

    await expect(
      adapter.runTurn({
        runId: 'run_db_hang',
        chatId: 'chat_1',
        messageId: 'msg_db_hang',
        agentProfile: {
          id: 'agent_db',
          name: 'Doubao',
          avatar: 'DB',
          kind: 'agent',
          providerType: 'doubao_cli',
          modelId: '9',
          systemPrompt: '',
          permissionTier: 'ask_high_risk',
          handoffRequiresApproval: false,
          config: { cliPath: binPath },
          createdAt: 0,
        },
        effectiveTier: 'ask_high_risk',
        cwd: tmpDir,
        externalSessionId: null,
        prompt: 'hi',
        history: [],
        apiKey: null,
        resolvedPlugins: { mcpServers: [], skills: [], skillsPromptAppend: '', fingerprint: 'none' } as never,
        signal: new AbortController().signal,
        emit: () => {},
        requestApproval: async () => 'approved',
        requestExternalHandoff: async () => ({ action: 'complete' }),
      }),
    ).rejects.toThrow(/长时间无响应/);

    expect(restartCalls).toBe(1);
  });

  it('drops stale --resume session ID and retries when Doubao reports missing conversation', async () => {
    const tmpDir = makeTempDir('weagent-db-stale-');
    const jsPath = path.join(tmpDir, 'stale-doubao.mjs');
    const binPath = path.join(tmpDir, 'doubao');

    fs.writeFileSync(
      jsPath,
      [
        'const args = process.argv.slice(2);',
        'if (args.includes("--resume")) {',
        '  console.error("No conversation found with session ID");',
        '  process.exit(1);',
        '} else {',
        '  console.log(JSON.stringify({ type: "system", session_id: "db-fresh-2" }));',
        '  console.log(JSON.stringify({ type: "result", is_error: false, result: "fresh doubao ok" }));',
        '  process.exit(0);',
        '}',
      ].join('\n'),
    );
    fs.writeFileSync(
      binPath,
      `#!/bin/sh\nexec "${process.execPath}" "${jsPath}" "$@"\n`,
      { mode: 0o755 },
    );

    const adapter = new DoubaoCliAdapter({
      protocol: 'stream_json',
      firstEventTimeoutMs: 5000,
    });
    const res = await adapter.runTurn({
      runId: 'run_db_stale',
      chatId: 'chat_1',
      messageId: 'msg_db_stale',
      agentProfile: {
        id: 'agent_db',
        name: 'Doubao',
        avatar: 'DB',
        kind: 'agent',
        providerType: 'doubao_cli',
        modelId: '9',
        systemPrompt: '',
        permissionTier: 'ask_high_risk',
        handoffRequiresApproval: false,
        config: { cliPath: binPath },
        createdAt: 0,
      },
      effectiveTier: 'ask_high_risk',
      cwd: tmpDir,
      externalSessionId: 'stale-db-sess-1',
      prompt: 'hi',
      history: [],
      apiKey: null,
      resolvedPlugins: { mcpServers: [], skills: [], skillsPromptAppend: '', fingerprint: 'none' } as never,
      signal: new AbortController().signal,
      emit: () => {},
      requestApproval: async () => 'approved',
      requestExternalHandoff: async () => ({ action: 'complete' }),
    });

    expect(res.finalText).toBe('fresh doubao ok');
    expect(res.externalSessionId).toBe('db-fresh-2');
  });

  it('builds DSH MCP patch YAML, maps non-interactive approval policy, and parses tool_use_id', () => {
    expect(buildDshMcpPatchYaml([])).toBe('');
    const yaml = buildDshMcpPatchYaml([
      {
        pluginId: 'builtin_agent_hub',
        name: 'agent-hub',
        trustPolicy: 'always_allow',
        transport: 'http',
        url: 'http://127.0.0.1:4789/mcp/agent-hub?chatId=c1&agentId=a1',
        headers: { 'x-test': '1' },
      },
      {
        pluginId: 'ext_stdio',
        name: 'my.tool',
        trustPolicy: 'always_ask',
        transport: 'stdio',
        command: 'node',
        args: ['server.js'],
        env: { FOO: 'bar' },
      },
    ]);
    expect(yaml).toContain("name: '@deepseek-ai/dsh-mcp-client'");
    expect(yaml).toContain('serverName: "agent-hub"');
    expect(yaml).toContain('toolLoading: "eager"');
    expect(yaml).toContain('transport: "streamable-http"');
    expect(yaml).toContain(
      'url: "http://127.0.0.1:4789/mcp/agent-hub?chatId=c1&agentId=a1"',
    );
    expect(yaml).toContain('serverName: "my_tool"');
    expect(yaml).toContain('transport: "stdio"');
    expect(yaml).toContain('command: "node"');

    for (const tier of [
      'read_only',
      'ask_all_writes',
      'ask_high_risk',
      'full_auto',
    ] as const) {
      expect(mapTierToDshFlags(tier).approvalPolicy).toBe('never');
    }

    const parsed = parseDshEventLine(
      JSON.stringify({
        type: 'tool_result',
        tool_use_id: 'dsh_tc_1',
        content: 'dsh ok',
      }),
    );
    expect(parsed?.toolEnd).toEqual({
      toolCallId: 'dsh_tc_1',
      status: 'completed',
      output: 'dsh ok',
    });
  });

  it('configures Codex headless approval_policy="never", drops stale resume, and parses mcp_tool_call', () => {
    const baseCtx = {
      runId: 'run_cx',
      chatId: 'chat_1',
      messageId: 'msg_1',
      agentProfile: {
        id: 'agent_cx',
        name: 'Codex',
        avatar: 'CX',
        kind: 'agent' as const,
        providerType: 'codex' as const,
        modelId: 'gpt-5-codex',
        systemPrompt: '',
        permissionTier: 'ask_high_risk' as const,
        handoffRequiresApproval: false,
        config: { reasoningEffort: 'medium' as const },
        createdAt: 0,
      },
      effectiveTier: 'ask_high_risk' as const,
      cwd: '/tmp',
      externalSessionId: 'stale-cx-1',
      prompt: 'hi',
      history: [],
      apiKey: null,
      resolvedPlugins: { mcpServers: [], skills: [], skillsPromptAppend: '', fingerprint: 'none' },
      signal: new AbortController().signal,
      emit: () => {},
      requestApproval: async () => 'approved' as const,
      requestExternalHandoff: async () => ({ action: 'complete' as const }),
    };

    const resumeArgs = buildCodexExecArgs(baseCtx);
    expect(resumeArgs.slice(0, 3)).toEqual(['exec', 'resume', 'stale-cx-1']);
    expect(resumeArgs).toContain('approval_policy="never"');

    const freshArgs = buildCodexExecArgs(baseCtx, null);
    expect(freshArgs[1]).toBe('--json');
    expect(freshArgs).not.toContain('resume');
    expect(freshArgs).toContain('approval_policy="never"');

    const mcpParsed = parseCodexEventLine(
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'item_9',
          type: 'mcp_tool_call',
          server: 'agent-hub',
          tool: 'mount_plugin',
          status: 'completed',
          arguments: { pluginIdOrName: 'pdf' },
          result: { ok: true },
        },
      }),
    );
    expect(mcpParsed?.toolEnd).toMatchObject({
      toolCallId: 'item_9',
      title: 'agent-hub:mount_plugin',
      kind: 'mcp_tool',
      status: 'completed',
    });

    expect(isCodexStaleSessionError('thread_id not found')).toBe(true);
  });

  it('auto-approves agent-hub tool calls in Antigravity ACP and prepares Gemini tool/CLI args', () => {
    expect(isWeAgentHubToolCall('mcp', 'agent-hub:list_available_plugins')).toBe(true);
    expect(isWeAgentHubToolCall('tool', 'mount_plugin')).toBe(true);
    expect(isWeAgentHubToolCall('tool', 'call_mounted_mcp_tool')).toBe(true);
    expect(isWeAgentHubToolCall('execute', 'bash')).toBe(false);
    expect(isWeAgentHubToolCall('edit', 'write_file')).toBe(false);

    const used = new Set<string>();
    expect(sanitizeGeminiToolName('agent-hub', 'list_available_plugins', used)).toBe(
      'agent-hub__list_available_plugins',
    );
    const numPrefixed = sanitizeGeminiToolName('123-srv', 'run', used);
    expect(numPrefixed).toBe('mcp_123-srv__run');
    expect(numPrefixed.length).toBeLessThanOrEqual(64);

    const baseGeminiCtx = {
      runId: 'run_gem',
      chatId: 'chat_1',
      messageId: 'msg_1',
      agentProfile: {
        id: 'agent_gem',
        name: 'Gemini',
        avatar: 'GM',
        kind: 'agent' as const,
        providerType: 'gemini' as const,
        modelId: 'gemini-2.5-pro',
        systemPrompt: '',
        permissionTier: 'ask_high_risk' as const,
        handoffRequiresApproval: false,
        config: {},
        createdAt: 0,
      },
      effectiveTier: 'ask_high_risk' as const,
      cwd: '/tmp',
      externalSessionId: null,
      prompt: 'hi',
      history: [],
      apiKey: null,
      resolvedPlugins: { mcpServers: [], skills: [], skillsPromptAppend: '', fingerprint: 'none' },
      signal: new AbortController().signal,
      emit: () => {},
      requestApproval: async () => 'approved' as const,
      requestExternalHandoff: async () => ({ action: 'complete' as const }),
    };

    expect(buildGeminiCliArgs(baseGeminiCtx, 'hello')).toEqual([
      '-p',
      'hello',
      '--output-format',
      'stream-json',
      '--approval-mode',
      'auto_edit',
      '-m',
      'gemini-2.5-pro',
    ]);
    expect(
      buildGeminiCliArgs({ ...baseGeminiCtx, effectiveTier: 'read_only' }, 'hello'),
    ).toContain('plan');
    expect(
      buildGeminiCliArgs({ ...baseGeminiCtx, effectiveTier: 'full_auto' }, 'hello'),
    ).toContain('yolo');
  });

  it('runs WorkBuddy & Doubao over ACP with clientInfo, stale session recovery, and bidirectional permission approval', async () => {
    const tmpDir = makeTempDir('weagent-acp-dual-');
    const acpServerJs = path.join(tmpDir, 'mock-acp-server.mjs');
    const acpBin = path.join(tmpDir, 'mock-acp-bin');

    fs.writeFileSync(
      acpServerJs,
      [
        'import readline from "node:readline";',
        'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
        'let sawClientInfo = false;',
        'let activeReqId = null;',
        'let activeSessionId = "acp-sess-new-1";',
        'function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }',
        'rl.on("line", (line) => {',
        '  if (!line.trim()) return;',
        '  const msg = JSON.parse(line);',
        '  if (msg.method === "initialize") {',
        '    sawClientInfo = Boolean(msg.params?.clientInfo?.name);',
        '    if (!sawClientInfo) {',
        '      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "clientInfo required" } });',
        '      return;',
        '    }',
        '    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });',
        '    return;',
        '  }',
        '  if (msg.method === "session/load") {',
        '    send({ jsonrpc: "2.0", id: msg.id, error: { code: -32001, message: "stale session" } });',
        '    return;',
        '  }',
        '  if (msg.method === "session/new") {',
        '    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: activeSessionId } });',
        '    return;',
        '  }',
        '  if (msg.method === "session/set_model" || msg.method === "session/set_mode") {',
        '    send({ jsonrpc: "2.0", id: msg.id, result: {} });',
        '    return;',
        '  }',
        '  if (msg.method === "session/prompt") {',
        '    activeReqId = msg.id;',
        '    const text = msg.params?.prompt?.[0]?.text || "";',
        '    const toolKind = text.includes("high-risk") ? "execute" : "edit";',
        '    const toolTitle = text.includes("high-risk") ? "Bash: rm -rf ./tmp-out" : "Write note.md";',
        '    send({',
        '      jsonrpc: "2.0",',
        '      id: 9001,',
        '      method: "session/request_permission",',
        '      params: {',
        '        sessionId: activeSessionId,',
        '        toolCall: { toolCallId: "tc_1", kind: toolKind, title: toolTitle, rawInput: { command: toolTitle } },',
        '        options: [',
        '          { optionId: "allow_once", kind: "allow_once", name: "Allow" },',
        '          { optionId: "reject_once", kind: "reject_once", name: "Reject" }',
        '        ]',
        '      }',
        '    });',
        '    return;',
        '  }',
        '  if (msg.id === 9001 && activeReqId !== null) {',
        '    const chosen = msg.result?.outcome?.optionId || "cancelled";',
        '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: activeSessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "decision:" + chosen } } } });',
        '    send({ jsonrpc: "2.0", id: activeReqId, result: { stopReason: "end_turn" } });',
        '    activeReqId = null;',
        '  }',
        '});',
      ].join('\n'),
    );
    fs.writeFileSync(
      acpBin,
      `#!/bin/sh\nexec "${process.execPath}" "${acpServerJs}" "$@"\n`,
      { mode: 0o755 },
    );

    const wbAdapter = new WorkBuddyCliAdapter({ protocol: 'acp' });
    const dbAdapter = new DoubaoCliAdapter({ protocol: 'acp', firstEventTimeoutMs: 5000 });

    const wbApprovals: string[] = [];
    const wbRes = await wbAdapter.runTurn({
      runId: 'run_wb_acp',
      chatId: 'chat_wb',
      messageId: 'msg_wb',
      agentProfile: {
        id: 'agent_wb',
        name: 'WorkBuddy',
        avatar: 'WB',
        kind: 'agent',
        providerType: 'workbuddy',
        modelId: 'auto',
        systemPrompt: '',
        permissionTier: 'ask_all_writes',
        handoffRequiresApproval: false,
        config: { cliPath: acpBin },
        createdAt: 0,
      },
      effectiveTier: 'ask_all_writes',
      cwd: tmpDir,
      externalSessionId: 'stale-wb-id',
      prompt: 'write a file',
      history: [],
      apiKey: null,
      resolvedPlugins: { mcpServers: [], skills: [], skillsPromptAppend: '', fingerprint: 'none' } as never,
      signal: new AbortController().signal,
      emit: () => {},
      requestApproval: async (req) => {
        wbApprovals.push(req.title);
        return 'approved';
      },
      requestExternalHandoff: async () => ({ action: 'complete' }),
    });
    expect(wbApprovals).toEqual(['Write note.md']);
    expect(wbRes.finalText).toBe('decision:allow_once');
    expect(wbRes.externalSessionId).toBe('acp-sess-new-1');

    // Doubao ACP in read_only rejects write without prompting, and in ask_high_risk prompts on rm -rf
    const dbReadOnlyRes = await dbAdapter.runTurn({
      runId: 'run_db_acp_ro',
      chatId: 'chat_db_ro',
      messageId: 'msg_db_ro',
      agentProfile: {
        id: 'agent_db',
        name: 'Doubao',
        avatar: 'DB',
        kind: 'agent',
        providerType: 'doubao_cli',
        modelId: '9',
        systemPrompt: '',
        permissionTier: 'read_only',
        handoffRequiresApproval: false,
        config: { cliPath: acpBin },
        createdAt: 0,
      },
      effectiveTier: 'read_only',
      cwd: tmpDir,
      externalSessionId: '38460296039484162',
      prompt: 'write a file',
      history: [],
      apiKey: null,
      resolvedPlugins: { mcpServers: [], skills: [], skillsPromptAppend: '', fingerprint: 'none' } as never,
      signal: new AbortController().signal,
      emit: () => {},
      requestApproval: async () => 'approved',
      requestExternalHandoff: async () => ({ action: 'complete' }),
    });
    expect(dbReadOnlyRes.finalText).toBe('decision:reject_once');

    const dbHighRiskApprovals: string[] = [];
    const dbHighRiskRes = await dbAdapter.runTurn({
      runId: 'run_db_acp_hr',
      chatId: 'chat_db_hr',
      messageId: 'msg_db_hr',
      agentProfile: {
        id: 'agent_db',
        name: 'Doubao',
        avatar: 'DB',
        kind: 'agent',
        providerType: 'doubao_cli',
        modelId: '9',
        systemPrompt: '',
        permissionTier: 'ask_high_risk',
        handoffRequiresApproval: false,
        config: { cliPath: acpBin },
        createdAt: 0,
      },
      effectiveTier: 'ask_high_risk',
      cwd: tmpDir,
      externalSessionId: null,
      prompt: 'run high-risk command',
      history: [],
      apiKey: null,
      resolvedPlugins: { mcpServers: [], skills: [], skillsPromptAppend: '', fingerprint: 'none' } as never,
      signal: new AbortController().signal,
      emit: () => {},
      requestApproval: async (req) => {
        dbHighRiskApprovals.push(req.title);
        return 'rejected';
      },
      requestExternalHandoff: async () => ({ action: 'complete' }),
    });
    expect(dbHighRiskApprovals).toEqual(['Bash: rm -rf ./tmp-out']);
    expect(dbHighRiskRes.finalText).toBe('decision:reject_once');

    await wbAdapter.disposeAll();
    await dbAdapter.disposeAll();
  });
});
