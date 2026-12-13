import type { PluginRecord } from '@weagent/shared';

export interface PlatformExtensionRegistry {
  listLoaded(): PluginRecord[];
}

export function createPlatformExtensionStub(): PlatformExtensionRegistry {
  return {
    listLoaded: () => [],
  };
}
