import type { AdapterRegistry } from '@weagent/adapters';
import type { ChatOrchestrator } from '@weagent/orchestrator';
import type { Repositories, SecretStore } from '@weagent/storage';

export interface DaemonContext {
  dataDir: string;
  startedAt: number;
  repos: Repositories;
  secretStore: SecretStore;
  adapters: AdapterRegistry;
  orchestrator: ChatOrchestrator;
}
