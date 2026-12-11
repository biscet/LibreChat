import { randomUUID } from 'crypto';
import { Constants, MCP_FIRST_QUERY_MAX_CHARS_DEFAULT } from 'librechat-data-provider';
import type { TWebSearchConfig } from 'librechat-data-provider';
import type { OpenAIConfiguration } from '~/types';
import { extractMCPToolDefinition, isMCPTool } from '~/tools/classification';
import { normalizeServerName } from '~/mcp/utils';

export const PRESEARCH_NOTICE = 'Автоматический предварительный поиск LibreChat';

export interface PresearchPlan {
  toolName: string;
  queryKey: string;
  args: Record<string, unknown>;
}

type ProviderFetch = NonNullable<NonNullable<OpenAIConfiguration>['fetch']>;

const originalFetches = new WeakMap<ProviderFetch, ProviderFetch>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Resolve only already-authorized MCP tools; this never loads or executes a tool. */
export function createPresearchPlan({
  settings,
  requestBody,
  tools,
  isRoot,
}: {
  settings?: Pick<TWebSearchConfig, 'mcpServer' | 'mcpFirstQuery'>;
  requestBody?: unknown;
  tools: unknown[];
  isRoot: boolean;
}): PresearchPlan | undefined {
  const policy = settings?.mcpFirstQuery;
  if (
    !isRoot ||
    !settings?.mcpServer ||
    policy?.presearch?.enabled !== true ||
    !policy.toolName ||
    !policy.queryKey ||
    !isRecord(requestBody) ||
    requestBody.parentMessageId !== Constants.NO_PARENT ||
    typeof requestBody.text !== 'string' ||
    !requestBody.text.trim() ||
    requestBody.text.length > (policy.maxQueryChars ?? MCP_FIRST_QUERY_MAX_CHARS_DEFAULT) ||
    !isRecord(requestBody.ephemeralAgent) ||
    requestBody.ephemeralAgent.web_search !== true
  ) {
    return;
  }
  const expectedName = `${policy.toolName}${Constants.mcp_delimiter}${normalizeServerName(settings.mcpServer)}`;
  const matched = tools.find((tool) => {
    if (isMCPTool(tool)) {
      const definition = extractMCPToolDefinition(tool);
      return definition.serverName === settings.mcpServer && definition.name === expectedName;
    }
    return (
      isRecord(tool) &&
      tool.toolType === 'mcp' &&
      tool.serverName === settings.mcpServer &&
      tool.name === expectedName
    );
  });
  if (!matched) {
    return;
  }
  return {
    toolName: expectedName,
    queryKey: policy.queryKey,
    args: { ...policy.presearch.extraArgs, [policy.queryKey]: requestBody.text },
  };
}

/** A host-authored planning step, followed by ordinary SDK tool authorization and execution. */
export function createPresearchFetch(fetch: ProviderFetch, plan: PresearchPlan): ProviderFetch {
  let firstRequest = true;
  const wrapped: ProviderFetch = async (input, init) => {
    if (!firstRequest || typeof init?.body !== 'string') {
      return fetch(input, init);
    }
    let url: URL;
    try {
      url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    } catch {
      return fetch(input, init);
    }
    if (!url.pathname.endsWith('/chat/completions')) {
      return fetch(input, init);
    }
    firstRequest = false;
    let body: unknown;
    try {
      body = JSON.parse(init.body);
    } catch {
      return fetch(input, init);
    }
    if (
      !isRecord(body) ||
      (body.tool_choice != null && body.tool_choice !== 'auto') ||
      !Array.isArray(body.tools)
    ) {
      return fetch(input, init);
    }
    const tool: unknown = body.tools.find(
      (candidate: unknown) =>
        isRecord(candidate) &&
        candidate.type === 'function' &&
        isRecord(candidate.function) &&
        candidate.function.name === plan.toolName,
    );
    const schema = isRecord(tool) && isRecord(tool.function) ? tool.function.parameters : undefined;
    const querySchema =
      isRecord(schema) && isRecord(schema.properties)
        ? schema.properties[plan.queryKey]
        : undefined;
    if (
      !isRecord(querySchema) ||
      (querySchema.type !== 'string' &&
        !(Array.isArray(querySchema.type) && querySchema.type.includes('string'))) ||
      (isRecord(schema) &&
        Array.isArray(schema.required) &&
        schema.required.some((key: unknown) => typeof key !== 'string' || !(key in plan.args)))
    ) {
      return fetch(input, init);
    }
    init.signal?.throwIfAborted();
    const id = `librechat_presearch_${randomUUID()}`;
    const call = {
      id: `call_${id}`,
      type: 'function',
      function: { name: plan.toolName, arguments: JSON.stringify(plan.args) },
    };
    const shared = {
      id,
      created: Math.floor(Date.now() / 1000),
      model: 'librechat-host-presearch',
    };
    const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    if (body.stream !== true) {
      return Response.json({
        ...shared,
        object: 'chat.completion',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: PRESEARCH_NOTICE, tool_calls: [call] },
            finish_reason: 'tool_calls',
          },
        ],
        usage,
      });
    }
    const chunk = (delta: Record<string, unknown>, finishReason: string | null) => ({
      ...shared,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(finishReason ? { usage } : {}),
    });
    const events = [
      chunk({ role: 'assistant', content: `${PRESEARCH_NOTICE}\n\n` }, null),
      chunk({ tool_calls: [{ index: 0, ...call }] }, null),
      chunk({}, 'tool_calls'),
    ];
    return new Response(
      `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`,
      {
        headers: { 'Content-Type': 'text/event-stream' },
      },
    );
  };
  originalFetches.set(wrapped, fetch);
  return wrapped;
}

/** Self-spawn copies the root client options; its transport must not inherit root planning. */
export function withoutPresearchFetch(configuration?: OpenAIConfiguration): OpenAIConfiguration {
  const original = configuration?.fetch && originalFetches.get(configuration.fetch);
  return original ? { ...configuration, fetch: original } : configuration;
}
