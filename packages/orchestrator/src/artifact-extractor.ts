import type {
  AgentProfile,
  Artifact,
  ChatSummary,
  ToolCallBlock,
} from '@weagent/shared';
import type { ArtifactsRepository } from '@weagent/storage';

const FILE_MUTATION_KINDS = new Set([
  'edit',
  'write',
  'delete',
  'edit_file',
  'write_file',
  'create_file',
  'delete_file',
  'move_file',
]);

export function extractFileChangesArtifact(params: {
  chat: ChatSummary;
  agentProfile: AgentProfile;
  toolCalls: ToolCallBlock[];
  artifactsRepo: ArtifactsRepository;
}): Artifact | null {
  const { chat, agentProfile, toolCalls, artifactsRepo } = params;
  if (!chat.projectId) return null;

  const filesMap = new Map<string, string>();
  for (const tc of toolCalls) {
    if (tc.status !== 'completed') continue;
    const kind = tc.kind.toLowerCase();
    const isMutating =
      FILE_MUTATION_KINDS.has(kind) ||
      /\b(write|edit|create|modify|patch|delete)\b/i.test(tc.title);
    if (!isMutating) continue;

    const action = kind.includes('delete') ? 'deleted' : 'modified';

    for (const loc of tc.locations || []) {
      if (loc) filesMap.set(loc, action);
    }

    if (tc.input && typeof tc.input === 'object') {
      const inp = tc.input as Record<string, unknown>;
      for (const key of ['path', 'file', 'filePath', 'target_file', 'TargetFile']) {
        const val = inp[key];
        if (typeof val === 'string' && val.trim()) {
          filesMap.set(val.trim(), action);
        }
      }
    }
  }

  if (filesMap.size === 0) return null;

  const files = Array.from(filesMap.entries()).map(([p, action]) => ({
    path: p,
    action,
  }));

  return artifactsRepo.create({
    projectId: chat.projectId,
    sourceChatId: chat.id,
    creatorAgentId: agentProfile.id,
    type: 'file_list',
    title: `${agentProfile.name} 变更文件 (${files.length})`,
    payload: {
      files,
      sourceChatId: chat.id,
      sourceSenderName: agentProfile.name,
    },
    visibility: 'project',
  });
}
