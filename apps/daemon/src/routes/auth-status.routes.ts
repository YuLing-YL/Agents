import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { checkAllCliAuthStatuses } from '@weagent/adapters';
import type { CliAuthStatusResponse, UnifiedEvent } from '@weagent/shared';

export interface AuthStatusController {
  getSnapshot: () => CliAuthStatusResponse;
  refresh: (warmupServices?: boolean) => Promise<CliAuthStatusResponse>;
}

export async function registerAuthStatusRoutes(
  app: FastifyInstance,
  options: {
    checkCliAuthStatuses: typeof checkAllCliAuthStatuses;
    broadcast: (event: UnifiedEvent) => void;
    skipAutoRefresh?: boolean;
  },
): Promise<AuthStatusController> {
  let snapshot: CliAuthStatusResponse = {
    checkedAt: 0,
    checking: false,
    items: [],
  };
  let inFlight: Promise<CliAuthStatusResponse> | null = null;

  const emitSnapshot = (next: CliAuthStatusResponse) => {
    options.broadcast({
      type: 'cli_auth_updated',
      checkedAt: next.checkedAt,
      checking: next.checking,
      items: next.items,
    });
  };

  const refresh = (warmupServices = true): Promise<CliAuthStatusResponse> => {
    if (inFlight) return inFlight;

    snapshot = {
      ...snapshot,
      checking: true,
    };
    emitSnapshot(snapshot);

    inFlight = options
      .checkCliAuthStatuses({ warmupServices })
      .then((items) => {
        snapshot = {
          checkedAt: Date.now(),
          checking: false,
          items,
        };
        emitSnapshot(snapshot);
        return snapshot;
      })
      .catch(() => {
        snapshot = {
          ...snapshot,
          checking: false,
        };
        emitSnapshot(snapshot);
        return snapshot;
      })
      .finally(() => {
        inFlight = null;
      });

    return inFlight;
  };

  app.get('/api/auth/status', async () => {
    if (
      snapshot.checkedAt === 0 &&
      !snapshot.checking &&
      !options.skipAutoRefresh
    ) {
      void refresh(true);
    }
    return snapshot;
  });

  app.post('/api/auth/status/refresh', async (req) => {
    const schema = z
      .object({
        warmupServices: z.boolean().optional(),
      })
      .optional();
    const body = schema.parse(req.body ?? {});
    return refresh(body?.warmupServices ?? true);
  });

  return {
    getSnapshot: () => snapshot,
    refresh,
  };
}
