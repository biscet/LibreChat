import { Constants, MCP_FIRST_QUERY_MAX_CHARS_DEFAULT } from 'librechat-data-provider';
import type { TWebSearchConfig } from 'librechat-data-provider';
import { extractMCPToolDefinition, isMCPTool } from '~/tools/classification';
import { normalizeServerName } from '~/mcp/utils';

export interface FirstSearchQueryAudit {
  proposedQuery: string;
  executedQuery: string;
}

interface FirstSearchQueryInput {
  settings?: Pick<TWebSearchConfig, 'mcpServer' | 'mcpFirstQuery'>;
  requestBody?: unknown;
  tool: unknown;
  toolCallId: string;
  args: unknown;
  isRoot: boolean;
}

interface FirstSearchQueryResult {
  args: unknown;
  audit?: FirstSearchQueryAudit;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Owned by one foreground run, so lazy tool reloads cannot reset the first-search decision. */
export function createFirstSearchQueryGuard() {
  let firstCall: { id: string; query: string; completed: boolean } | undefined;

  function prepare({
    settings,
    requestBody,
    tool,
    toolCallId,
    args,
    isRoot,
  }: FirstSearchQueryInput): FirstSearchQueryResult {
    const policy = settings?.mcpFirstQuery;
    if (
      !isRoot ||
      !settings?.mcpServer ||
      !policy?.toolName ||
      !policy.queryKey ||
      !isRecord(requestBody) ||
      requestBody.parentMessageId !== Constants.NO_PARENT ||
      typeof requestBody.text !== 'string' ||
      requestBody.text.trim().length === 0 ||
      requestBody.text.length > (policy.maxQueryChars ?? MCP_FIRST_QUERY_MAX_CHARS_DEFAULT) ||
      (isRecord(requestBody.ephemeralAgent) && requestBody.ephemeralAgent.web_search === false) ||
      !isMCPTool(tool) ||
      !isRecord(args) ||
      !toolCallId
    ) {
      return { args };
    }
    const proposedQuery = args[policy.queryKey];
    if (typeof proposedQuery !== 'string') {
      return { args };
    }

    const definition = extractMCPToolDefinition(tool);
    const expectedName = `${policy.toolName}${Constants.mcp_delimiter}${normalizeServerName(settings.mcpServer)}`;
    if (
      definition.serverName !== settings.mcpServer ||
      (definition.serverToolName ?? policy.toolName) !== policy.toolName ||
      (definition.serverToolName == null && definition.name !== expectedName) ||
      (firstCall != null && firstCall.id !== toolCallId)
    ) {
      return { args };
    }

    firstCall ??= { id: toolCallId, query: requestBody.text, completed: false };
    if (proposedQuery === firstCall.query) {
      return { args };
    }
    return {
      args: { ...args, [policy.queryKey]: firstCall.query },
      audit: { proposedQuery, executedQuery: firstCall.query },
    };
  }

  return {
    prepare,
    commit(toolCallId: string): void {
      if (firstCall?.id === toolCallId) {
        firstCall.completed = true;
      }
    },
    release(toolCallId: string): void {
      if (firstCall?.id === toolCallId && !firstCall.completed) {
        firstCall = undefined;
      }
    },
  };
}

/** Keep model-authored arguments intact; expose the executed query in the persisted tool result. */
export function appendFirstSearchQueryAudit(
  content: string | unknown[],
  audit?: FirstSearchQueryAudit,
): string | unknown[] {
  if (audit == null) {
    return content;
  }
  const text = `[LibreChat search query audit]\nModel-proposed query: ${JSON.stringify(audit.proposedQuery)}\nExecuted query (verbatim user question): ${JSON.stringify(audit.executedQuery)}`;
  return typeof content === 'string'
    ? `${content}\n\n${text}`
    : [...content, { type: 'text', text }];
}
