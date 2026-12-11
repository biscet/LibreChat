import { z } from 'zod';
import { Constants } from 'librechat-data-provider';
import { tool } from '@librechat/agents/langchain/tools';
import type {
  ToolExecuteBatchRequest,
  SubagentExecutionContext,
  ToolExecuteResult,
} from '@librechat/agents';
import { createFirstSearchQueryGuard, appendFirstSearchQueryAudit } from './search';
import { createToolExecuteHandler } from './handlers';

type GuardInput = Parameters<ReturnType<typeof createFirstSearchQueryGuard>['prepare']>[0];

const question = 'А можно ли покупать наушники в гта6?';
const modelQuery = 'можно ли купить Grand Theft Auto VI';
const settings = {
  mcpServer: 'exa',
  mcpFirstQuery: { toolName: 'web_search_exa', queryKey: 'query' },
};
const toolName = 'web_search_exa_mcp_exa';
const requestBody: {
  text: string;
  parentMessageId: string;
  conversationId: string;
  ephemeralAgent: { web_search: boolean };
} = {
  text: question,
  parentMessageId: String(Constants.NO_PARENT),
  conversationId: 'already-allocated-id',
  ephemeralAgent: { web_search: true },
};

function input(overrides: Partial<GuardInput> = {}): GuardInput {
  return {
    settings,
    requestBody,
    tool: { name: toolName, mcp: true, mcpRawServerName: 'exa' },
    toolCallId: 'first',
    args: { query: modelQuery, objective: 'Find evidence', numResults: 5 },
    isRoot: true,
    ...overrides,
  };
}

describe('first new-chat MCP search query', () => {
  it('uses the exact question, leaves other arguments intact and records the rewrite', () => {
    const original = input();
    const result = createFirstSearchQueryGuard().prepare(original);
    expect(result.args).toEqual({ query: question, objective: 'Find evidence', numResults: 5 });
    expect(result.audit).toEqual({ proposedQuery: modelQuery, executedQuery: question });
    expect(original.args).toEqual({ query: modelQuery, objective: 'Find evidence', numResults: 5 });
  });

  it('keeps subsequent searches free and retries of the same call anchored', () => {
    const guard = createFirstSearchQueryGuard();
    guard.prepare(input());
    guard.commit('first');
    const next = input({ toolCallId: 'second', args: { query: 'GTA VI headphones stores' } });
    expect(guard.prepare(next)).toEqual({ args: next.args });
    expect(guard.prepare(input()).args).toEqual({
      query: question,
      objective: 'Find evidence',
      numResults: 5,
    });
    guard.release('first');
    expect(guard.prepare(next)).toEqual({ args: next.args });
  });

  it('does not consume the first search when a failed invocation is released', () => {
    const guard = createFirstSearchQueryGuard();
    guard.prepare(input());
    guard.release('first');
    expect(guard.prepare(input({ toolCallId: 'retry' })).audit?.executedQuery).toBe(question);
  });

  it('counts an already-correct first query without adding a rewrite notice', () => {
    const guard = createFirstSearchQueryGuard();
    const correct = input({ args: { query: question } });
    expect(guard.prepare(correct)).toEqual({ args: correct.args });
    guard.commit('first');
    const next = input({ toolCallId: 'second' });
    expect(guard.prepare(next)).toEqual({ args: next.args });
  });

  it.each<Partial<GuardInput>>([
    { settings: {} },
    { settings: { mcpServer: 'exa' } },
    { isRoot: false },
    { requestBody: { ...requestBody, parentMessageId: 'earlier-message', text: 'А на PS5?' } },
    { requestBody: { ...requestBody, ephemeralAgent: { web_search: false } } },
    { requestBody: { ...requestBody, text: ['not', 'text'] } },
    { requestBody: { ...requestBody, text: '' } },
    { requestBody: { ...requestBody, text: 'x'.repeat(2049) } },
    { requestBody: undefined },
    { tool: { name: 'web_fetch_exa_mcp_exa', mcp: true, mcpRawServerName: 'exa' } },
    { tool: { name: toolName, mcp: true, mcpRawServerName: 'other-server' } },
    { tool: { name: toolName } },
    { args: '{"query":"unparsed"}' },
    { args: { query: 12 } },
  ])('does not alter an ineligible call (%#)', (overrides) => {
    const guard = createFirstSearchQueryGuard();
    const original = input(overrides);
    expect(guard.prepare(original)).toEqual({ args: original.args });
    expect(guard.prepare(input()).audit?.executedQuery).toBe(question);
  });

  it('honors the configured text limit and never truncates the question', () => {
    const original = input({
      settings: { ...settings, mcpFirstQuery: { ...settings.mcpFirstQuery, maxQueryChars: 10 } },
    });
    expect(createFirstSearchQueryGuard().prepare(original)).toEqual({ args: original.args });
  });

  it('isolates runs and user questions', () => {
    const one = createFirstSearchQueryGuard();
    const two = createFirstSearchQueryGuard();
    one.prepare(input());
    const otherQuestion = 'Можно ли к GGUF подключить LoRA?';
    const result = two.prepare(input({ requestBody: { ...requestBody, text: otherQuestion } }));
    expect(result.audit?.executedQuery).toBe(otherQuestion);
    expect(one.prepare(input()).audit?.executedQuery).toBe(question);
  });

  it('appends the actual and proposed query without changing an error prefix', () => {
    const audit = { proposedQuery: modelQuery, executedQuery: question };
    const output = appendFirstSearchQueryAudit('Error: [exa] tool call failed: unavailable', audit);
    expect(output).toEqual(expect.stringMatching(/^Error: \[exa\] tool call failed: unavailable/));
    expect(output).toEqual(
      expect.stringContaining(
        `Executed query (verbatim user question): ${JSON.stringify(question)}`,
      ),
    );
    expect(output).toEqual(
      expect.stringContaining(`Model-proposed query: ${JSON.stringify(modelQuery)}`),
    );
    expect(appendFirstSearchQueryAudit('unchanged')).toBe('unchanged');
  });

  it('adds a text audit to array tool content without mutating the result', () => {
    const content = [{ type: 'text', text: 'Search evidence' }];
    const result = appendFirstSearchQueryAudit(content, {
      proposedQuery: modelQuery,
      executedQuery: question,
    });
    expect(result).toEqual([
      content[0],
      { type: 'text', text: expect.stringContaining(JSON.stringify(question)) },
    ]);
    expect(content).toEqual([{ type: 'text', text: 'Search evidence' }]);
  });
});

describe('foreground search invocation', () => {
  function setup(loaded = true) {
    const calls: Array<{ query: string }> = [];
    const searchTool = Object.assign(
      tool(
        async (args) => {
          calls.push(args);
          return ['Search evidence', undefined];
        },
        {
          name: toolName,
          schema: z.object({ query: z.string() }),
          responseFormat: 'content_and_artifact',
        },
      ),
      { mcp: true, mcpRawServerName: 'exa' },
    );
    const handler = createToolExecuteHandler({
      loadTools: async () => ({ loadedTools: loaded ? [searchTool] : [] }),
    });
    const invoke = (
      id: string,
      body = requestBody,
      executionContext?: SubagentExecutionContext,
    ): Promise<ToolExecuteResult[]> =>
      new Promise((resolve, reject) => {
        const batch: ToolExecuteBatchRequest = {
          toolCalls: [{ id, name: toolName, args: { query: modelQuery } }],
          configurable: { req: { body, config: { webSearch: settings } } },
          executionContext,
          resolve,
          reject,
        };
        void handler.handle('on_tool_execute', batch);
      });
    return { calls, invoke };
  }

  it('executes the anchored query and exposes its audit in the returned result', async () => {
    const { calls, invoke } = setup();
    const [first] = await invoke('first');
    const [second] = await invoke('second');
    expect(calls).toEqual([{ query: question }, { query: modelQuery }]);
    expect(first.status).toBe('success');
    expect(first.content).toEqual(expect.stringContaining(JSON.stringify(question)));
    expect(first.content).toEqual(expect.stringContaining(JSON.stringify(modelQuery)));
    expect(second.content).toBe('Search evidence');
  });

  it('leaves contextual follow-up searches unchanged', async () => {
    const { calls, invoke } = setup();
    await invoke('follow-up', { ...requestBody, parentMessageId: 'previous', text: 'А на PS5?' });
    expect(calls).toEqual([{ query: modelQuery }]);
  });

  it('leaves child-agent search queries unchanged', async () => {
    const { calls, invoke } = setup();
    await invoke('child', requestBody, {
      rootRunId: 'root-run',
      hookSessionId: 'child-session',
      depth: 1,
      ancestry: [],
    });
    expect(calls).toEqual([{ query: modelQuery }]);
  });

  it('does not manufacture or invoke a search tool when it was not loaded', async () => {
    const { calls, invoke } = setup(false);
    const [result] = await invoke('unavailable', {
      ...requestBody,
      ephemeralAgent: { web_search: false },
    });
    expect(calls).toEqual([]);
    expect(result.status).toBe('error');
  });
});
