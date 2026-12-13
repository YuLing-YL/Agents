import type { Repositories } from './repositories/index.js';

export function seedInitialDataIfEmpty(repos: Repositories): void {
  const existingAgents = repos.agents.list();
  if (existingAgents.length > 0) return;

  const agyDev = repos.agents.create({
    id: 'agent_agy_dev',
    name: 'Antigravity-主力开发',
    avatar: '开',
    kind: 'agent',
    providerType: 'antigravity',
    modelId: 'gemini-4-neon',
    systemPrompt:
      '你是经验丰富的全栈开发工程师，擅长在本地项目工作区中编写高质量代码、运行测试并输出清晰的变更说明。',
    permissionTier: 'ask_high_risk',
    handoffRequiresApproval: false,
    config: {
      reasoningEffort: 'high',
    },
  });

  repos.agents.create({
    id: 'agent_agy_review',
    name: 'Antigravity-代码审查',
    avatar: '审',
    kind: 'agent',
    providerType: 'antigravity',
    modelId: 'gemini-4-neon',
    systemPrompt:
      '你是严谨的代码审查专家，专注于发现架构隐患、边界错误、并发问题与安全漏洞。严禁修改文件，只给出可执行审查建议。',
    permissionTier: 'read_only',
    handoffRequiresApproval: true,
    config: {
      reasoningEffort: 'high',
    },
  });

  repos.agents.create({
    id: 'agent_gemini_advisor',
    name: 'Gemini-方案顾问',
    avatar: '顾',
    kind: 'chat',
    providerType: 'gemini',
    modelId: 'gemini-2.5-flash',
    systemPrompt:
      '你是技术架构与方案顾问，回答结构清晰、重点突出，适合快速对比方案并输出可执行建议供工程 Agent 落地。',
    permissionTier: 'read_only',
    handoffRequiresApproval: false,
  });

  repos.agents.create({
    id: 'agent_openai_helper',
    name: 'OpenAI-通用助手',
    avatar: '助',
    kind: 'chat',
    providerType: 'openai_compat',
    modelId: 'gpt-4o-mini',
    systemPrompt:
      '你是通用 AI 助手，兼容 OpenAI / DeepSeek / Ollama 接口，擅长总结、文档撰写与技术问答。',
    permissionTier: 'read_only',
    handoffRequiresApproval: false,
    config: {
      baseURL: 'https://api.openai.com/v1',
    },
  });

  const starterChat = repos.chats.create({
    id: 'chat_starter_agy',
    type: 'direct',
    title: agyDev.name,
    memberAgentIds: [agyDev.id],
  });

  repos.messages.create({
    chatId: starterChat.id,
    senderType: 'system',
    blocks: [
      {
        type: 'text',
        text: '欢迎使用 WeAgent！已为你预置 4 个联系人实例。你可以在顶部栏为当前会话绑定本地项目目录，或在右上角进入通讯录 / 插件中心配置模型与扩展能力。',
      },
    ],
    status: 'done',
  });
}
