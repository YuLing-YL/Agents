import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  GROUPED_DEFAULT_AGY_MODELS,
} from './antigravity/acp-adapter.js';
import { parseClaudeEventLine } from './claude/claude-adapter.js';
import { runDetachedCliProcess } from './cli-process.js';
import {
  buildCodexExecArgs,
  listCodexCachedModels,
  parseCodexEventLine,
} from './codex/codex-adapter.js';
import {
  buildDshModelPatchYaml,
  listDeepSeekHarnessModels,
  parseDshEventLine,
  parseDshPatchModels,
  resolveDshDefaultProvider,
} from './deepseek-harness/dsh-adapter.js';
import { scanLocalAiSoftware } from './discovery.js';
import {
  buildDoubaoExecArgs,
  parseDoubaoEventLine,
  parseDoubaoModelListOutput,
  resolveDoubaoCliPath,
} from './doubao/doubao-cli-adapter.js';
import {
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
    const adapter = new WorkBuddyCliAdapter();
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
});
