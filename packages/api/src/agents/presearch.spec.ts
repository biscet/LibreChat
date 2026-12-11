import { z } from 'zod';
import { Constants } from 'librechat-data-provider';
import { Providers, initializeModel } from '@librechat/agents';
import { tool as createTool } from '@librechat/agents/langchain/tools';
import { HumanMessage, ToolMessage } from '@librechat/agents/langchain/messages';
import type { ToolExecuteResult } from '@librechat/agents';
import {
  PRESEARCH_NOTICE,
  createPresearchPlan,
  createPresearchFetch,
  withoutPresearchFetch,
} from './presearch';
import { createToolExecuteHandler } from './handlers';

const question = 'А можно ли покупать наушники в гта6?';
const name = 'web_search_exa_mcp_exa';
const settings = {
  mcpServer: 'exa',
  mcpFirstQuery: {
    toolName: 'web_search_exa',
    queryKey: 'query',
    presearch: { enabled: true, extraArgs: { numResults: 5, objective: PRESEARCH_NOTICE } },
  },
};
const requestBody = {
  text: question,
  parentMessageId: Constants.NO_PARENT,
  ephemeralAgent: { web_search: true },
};
const tool = {
  type: 'function' as const,
  function: {
    name,
    description: 'Search the web',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        numResults: { type: 'number' },
        objective: { type: 'string' },
      },
      required: ['query'],
    },
  },
};
const loadedTool = { name, toolType: 'mcp', serverName: 'exa' };
const plan = {
  toolName: name,
  queryKey: 'query',
  args: { ...settings.mcpFirstQuery.presearch.extraArgs, query: question },
};
const url = 'https://model.invalid/v1/chat/completions';
const request = (body: Record<string, unknown> = {}) => ({
  method: 'POST',
  body: JSON.stringify({
    model: 'Whittle',
    messages: [{ role: 'user', content: question }],
    tools: [tool],
    ...body,
  }),
});

describe('host presearch admission', () => {
  const input = { settings, requestBody, tools: [loadedTool], isRoot: true };

  it('plans the literal question only against the configured loaded MCP tool', () => {
    expect(createPresearchPlan(input)).toEqual(plan);
    expect(
      createPresearchPlan({ ...input, tools: [{ name, mcp: true, mcpRawServerName: 'exa' }] }),
    ).toEqual(plan);
  });

  it.each([
    { settings: undefined },
    {
      settings: { ...settings, mcpFirstQuery: { ...settings.mcpFirstQuery, presearch: undefined } },
    },
    {
      settings: {
        ...settings,
        mcpFirstQuery: { ...settings.mcpFirstQuery, presearch: { enabled: false } },
      },
    },
    { isRoot: false },
    { requestBody: { ...requestBody, parentMessageId: 'previous' } },
    { requestBody: { ...requestBody, ephemeralAgent: { web_search: false } } },
    { requestBody: { ...requestBody, ephemeralAgent: undefined } },
    { requestBody: { ...requestBody, text: ['invalid'] } },
    { requestBody: { ...requestBody, text: '' } },
    { requestBody: { ...requestBody, text: 'x'.repeat(2049) } },
    { tools: [] },
    { tools: [{ name, toolType: 'mcp', serverName: 'other' }] },
    { tools: [{ name, toolType: 'function', serverName: 'exa' }] },
    { tools: [{ name: 'fetch_mcp_exa', toolType: 'mcp', serverName: 'exa' }] },
  ])('leaves ineligible requests unchanged (%#)', (overrides) => {
    expect(createPresearchPlan({ ...input, ...overrides })).toBeUndefined();
  });

  it('never lets configured extra args replace the user query', () => {
    expect(
      createPresearchPlan({
        ...input,
        settings: {
          ...settings,
          mcpFirstQuery: {
            ...settings.mcpFirstQuery,
            presearch: { enabled: true, extraArgs: { query: 'wrong subject' } },
          },
        },
      })?.args.query,
    ).toBe(question);
  });
});

describe('host presearch transport', () => {
  it.each([false, true])(
    'real SDK decodes host planning (stream=%s), then calls provider with evidence',
    async (streaming) => {
      const network = jest.fn(async (_input, init) => {
        const body = JSON.parse(init.body);
        expect(body.messages.at(-1)).toMatchObject({
          role: 'tool',
          content: 'Actual search evidence',
        });
        expect(body.tools).toHaveLength(2);
        const shared = { id: 'provider_answer', model: 'Whittle', created: 1 };
        return streaming
          ? new Response(
              `data: ${JSON.stringify({ ...shared, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: 'Answer from evidence' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
              { headers: { 'Content-Type': 'text/event-stream' } },
            )
          : Response.json({
              ...shared,
              object: 'chat.completion',
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: 'Answer from evidence' },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
            });
      });
      const clientOptions = {
        model: 'Whittle',
        apiKey: 'test-key',
        streaming,
        includeReasoningContent: true,
        configuration: {
          baseURL: 'https://model.invalid/v1',
          fetch: createPresearchFetch(network, plan),
        },
      };
      const model = initializeModel({
        provider: Providers.OPENAI,
        clientOptions,
        tools: [tool, { ...tool, function: { ...tool.function, name: 'web_fetch_exa_mcp_exa' } }],
      });
      const human = new HumanMessage(question);
      const first = await model.invoke([human]);
      expect(network).not.toHaveBeenCalled();
      expect(first.content).toContain(PRESEARCH_NOTICE);
      expect(first.tool_calls).toEqual([
        {
          id: expect.stringMatching(/^call_librechat_presearch_/),
          name,
          args: plan.args,
          type: 'tool_call',
        },
      ]);
      if (streaming) {
        expect(first.usage_metadata?.total_tokens).toBe(0);
        expect(first.response_metadata.model_name).toBe('librechat-host-presearch');
      } else {
        expect(first.response_metadata).toMatchObject({ tokenUsage: { totalTokens: 0 } });
      }
      const execute = jest.fn(async (_args: typeof plan.args) => [
        'Actual search evidence',
        undefined,
      ]);
      const searchTool = Object.assign(
        createTool(execute, {
          name,
          schema: z.object({ query: z.string(), numResults: z.number(), objective: z.string() }),
          responseFormat: 'content_and_artifact',
        }),
        { mcp: true, mcpRawServerName: 'exa' },
      );
      const handler = createToolExecuteHandler({
        loadTools: async () => ({ loadedTools: [searchTool] }),
      });
      const results = await new Promise<ToolExecuteResult[]>((resolve, reject) => {
        void handler.handle('on_tool_execute', {
          toolCalls: first.tool_calls!.map(
            (call: { id?: string; name: string; args: Record<string, unknown> }) => ({
              id: call.id!,
              name: call.name,
              args: call.args,
            }),
          ),
          configurable: { req: { body: requestBody, config: { webSearch: settings } } },
          resolve,
          reject,
        });
      });
      expect(execute).toHaveBeenCalledTimes(1);
      expect(execute.mock.calls[0]?.[0]).toEqual(plan.args);
      expect(results[0].status).toBe('success');
      const evidence = new ToolMessage({
        content: String(results[0].content),
        tool_call_id: first.tool_calls![0].id!,
        name,
      });
      const second = await model.invoke([human, first, evidence]);
      expect(second.content).toBe('Answer from evidence');
      expect(network).toHaveBeenCalledTimes(1);
    },
  );

  it('passes subsequent requests and existing transport options through by identity', async () => {
    const network = jest.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      Response.json({ provider: true }),
    );
    const fetch = createPresearchFetch(network, plan);
    const first = await fetch(url, request());
    expect(await first.json()).toMatchObject({
      id: expect.stringMatching(/^librechat_presearch_/),
      model: 'librechat-host-presearch',
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    });
    const init = {
      ...request(),
      signal: new AbortController().signal,
      headers: { 'X-Test': 'preserved' },
    };
    await fetch(url, init);
    expect(network).toHaveBeenCalledWith(url, init);
    expect(network.mock.calls[0][1]).toBe(init);
  });

  it.each(['none', 'required', { type: 'function', function: { name } }])(
    'preserves explicit tool choice %j',
    async (tool_choice) => {
      const network = jest.fn(async () => Response.json({ provider: true }));
      const fetch = createPresearchFetch(network, plan);
      await fetch(url, request({ tool_choice }));
      await fetch(url, request());
      expect(network).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    { tools: [] },
    { tools: [{ ...tool, function: { ...tool.function, name: 'another_tool' } }] },
    { tools: [{ ...tool, function: { ...tool.function, parameters: {} } }] },
    {
      tools: [
        {
          ...tool,
          function: {
            ...tool.function,
            parameters: { ...tool.function.parameters, required: ['missing'] },
          },
        },
      ],
    },
  ])(
    'does not manufacture a tool absent from the actual valid model binding (%#)',
    async (body) => {
      const network = jest.fn(async () => Response.json({ provider: true }));
      await createPresearchFetch(network, plan)(url, request(body));
      expect(network).toHaveBeenCalledTimes(1);
    },
  );

  it('does not intercept Responses, malformed requests or aborted planning', async () => {
    const network = jest.fn(async () => Response.json({ provider: true }));
    await createPresearchFetch(network, plan)('https://model.invalid/v1/responses', request());
    await createPresearchFetch(network, plan)(url, { body: '{invalid' });
    const controller = new AbortController();
    controller.abort();
    await expect(
      createPresearchFetch(network, plan)(url, { ...request(), signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(network).toHaveBeenCalledTimes(2);
  });

  it('isolates separate runs and removes root planning from copied child transports', async () => {
    const network = jest.fn(async () => Response.json({ provider: true }));
    const configuration = {
      fetch: createPresearchFetch(network, plan),
      baseURL: 'https://model.invalid/v1',
    };
    const child = withoutPresearchFetch(configuration);
    expect(child).toEqual({ fetch: network, baseURL: configuration.baseURL });
    expect(configuration.fetch).not.toBe(network);
    await child!.fetch!(url, request());
    await configuration.fetch(url, request());
    await createPresearchFetch(network, plan)(url, request());
    expect(network).toHaveBeenCalledTimes(1);
  });
});
