import {
  executeAgentHubTool,
  getToolDefinitionsForContext,
  type AgentHubRequestContext,
  type AgentHubToolDeps,
} from './tools.js';

export interface McpJsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface McpJsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export async function handleMcpJsonRpcRequest(
  rawBody: unknown,
  ctx: AgentHubRequestContext,
  deps: AgentHubToolDeps,
): Promise<{ statusCode: number; body: McpJsonRpcResponse | null }> {
  if (!rawBody || typeof rawBody !== 'object') {
    return {
      statusCode: 400,
      body: {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid JSON-RPC request body' },
      },
    };
  }

  const req = rawBody as McpJsonRpcRequest;
  const id = req.id !== undefined ? req.id : null;
  const method = req.method || '';

  // Notifications without an id do not expect a JSON-RPC result body
  if (method.startsWith('notifications/') || (req.id === undefined && method === 'initialized')) {
    return { statusCode: 202, body: null };
  }

  if (method === 'initialize') {
    const requestedProtocol =
      typeof req.params?.protocolVersion === 'string'
        ? req.params.protocolVersion
        : '2025-03-26';
    return {
      statusCode: 200,
      body: {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: requestedProtocol,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: 'agent-hub-mcp',
            version: '0.1.0',
          },
        },
      },
    };
  }

  if (method === 'ping') {
    return {
      statusCode: 200,
      body: { jsonrpc: '2.0', id, result: {} },
    };
  }

  if (method === 'tools/list') {
    return {
      statusCode: 200,
      body: {
        jsonrpc: '2.0',
        id,
        result: {
          tools: getToolDefinitionsForContext(ctx, deps),
        },
      },
    };
  }

  if (method === 'tools/call') {
    const toolName = String(req.params?.name || '');
    const toolArgs = req.params?.arguments;
    try {
      const outcome = await executeAgentHubTool(ctx, toolName, toolArgs, deps);
      return {
        statusCode: 200,
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(outcome.data, null, 2),
              },
            ],
            isError: !outcome.ok,
          },
        },
      };
    } catch (err) {
      return {
        statusCode: 200,
        body: {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: `工具调用参数或执行错误: ${err instanceof Error ? err.message : String(err)}`,
              },
            ],
            isError: true,
          },
        },
      };
    }
  }

  return {
    statusCode: 200,
    body: {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: `Method not found: ${method}`,
      },
    },
  };
}
