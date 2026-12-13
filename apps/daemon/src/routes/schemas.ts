import { z } from 'zod';

export const providerEnum = z.enum([
  'antigravity',
  'workbuddy',
  'deepseek_harness',
  'doubao_cli',
  'codex',
  'claude',
  'gemini',
  'openai_compat',
  'desktop_bridge',
]);

export const authModeEnum = z.enum([
  'cli',
  'api_key',
  'local_server',
  'desktop_bridge',
]);

export const presetEnum = z.enum([
  'doubao_ark',
  'lm_studio',
  'ollama',
  'deepseek_api',
  'custom',
]);

export const tierEnum = z.enum([
  'read_only',
  'ask_all_writes',
  'ask_high_risk',
  'full_auto',
]);

export const reasoningEffortEnum = z.enum([
  'default',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

export const trustPolicyEnum = z.enum([
  'inherit',
  'always_allow',
  'always_ask',
]);
