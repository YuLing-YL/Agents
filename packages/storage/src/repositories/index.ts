import type { WeAgentDbHandle } from '../db.js';
import type { SecretStore } from '../secrets.js';
import { AgentsRepository } from './agents.repo.js';
import { ArtifactsRepository } from './artifacts.repo.js';
import { ChatsRepository } from './chats.repo.js';
import { HandoffsRepository } from './handoffs.repo.js';
import { MessagesRepository } from './messages.repo.js';
import { PluginsRepository } from './plugins.repo.js';
import { ProjectsRepository } from './projects.repo.js';

export interface Repositories {
  projects: ProjectsRepository;
  agents: AgentsRepository;
  chats: ChatsRepository;
  messages: MessagesRepository;
  artifacts: ArtifactsRepository;
  plugins: PluginsRepository;
  handoffs: HandoffsRepository;
}

export function createRepositories(
  handle: WeAgentDbHandle,
  secretStore: SecretStore,
): Repositories {
  const projects = new ProjectsRepository(handle);
  const agents = new AgentsRepository(handle, secretStore);
  const chats = new ChatsRepository(handle, agents, projects);
  const messages = new MessagesRepository(handle);
  const artifacts = new ArtifactsRepository(handle);
  const plugins = new PluginsRepository(handle, secretStore);
  const handoffs = new HandoffsRepository(handle);

  return {
    projects,
    agents,
    chats,
    messages,
    artifacts,
    plugins,
    handoffs,
  };
}

export * from './projects.repo.js';
export * from './agents.repo.js';
export * from './chats.repo.js';
export * from './messages.repo.js';
export * from './artifacts.repo.js';
export * from './plugins.repo.js';
export * from './handoffs.repo.js';
