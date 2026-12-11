const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const root =
  process.env.LIBRECHAT_NODE_MODULES ||
  require('node:path').resolve(__dirname, '../../node_modules');
const agents = `${root}/@librechat/agents`;
const { AIMessage, HumanMessage, ToolMessage } = require(
  `${agents}/dist/cjs/langchain/messages.cjs`,
);
const { getTokenCountForMessage: count } = require(`${agents}/dist/cjs/utils/tokens.cjs`);
const { createPruneMessages } = require(`${agents}/dist/cjs/messages/prune.cjs`);
const chars = (text) => text.length;
const measure = (message) => count(message, chars);
const assistant = (kwargs) => new AIMessage({ content: 'ok', additional_kwargs: kwargs });
const base = measure(assistant({}));
assert.equal(measure(assistant({ reasoning_content: 'abc' })), base + 3);
assert.equal(measure(assistant({ reasoning: 'abc' })), base + 3);
assert.equal(measure(assistant({ reasoning_content: 'abc', reasoning: 'abc' })), base + 3);
assert.equal(measure(assistant({ reasoning_content: 'abc', reasoning: 'different' })), base + 12);
const block = [{ type: 'reasoning_content', reasoning_content: 'abc' }];
assert.equal(
  measure(new AIMessage({ content: block, additional_kwargs: { reasoning_content: 'abc' } })),
  measure(new AIMessage({ content: block })),
);
assert.equal(
  measure(new HumanMessage({ content: 'ok', additional_kwargs: { reasoning_content: 'abc' } })),
  measure(new HumanMessage({ content: 'ok' })),
);
let getterCalls = 0;
const unsafe = {};
Object.defineProperty(unsafe, 'reasoning_content', {
  get() {
    getterCalls++;
    return 'secret';
  },
});
assert.throws(() => measure(assistant(unsafe)), /metadata_accessor/);
assert.equal(getterCalls, 0);

function makePruner(extra = {}) {
  return createPruneMessages({
    maxTokens: 1000,
    startIndex: 0,
    tokenCounter: measure,
    indexTokenCountMap: {},
    getInstructionTokens: () => 50,
    ...extra,
  });
}
assert.equal(makePruner()({ messages: [] }).contextBudget, 950);
assert.equal(makePruner({ completionTokens: 400 })({ messages: [] }).contextBudget, 600);
assert.equal(
  makePruner({ completionTokens: 400, reserveRatio: 0.8 })({ messages: [] }).contextBudget,
  200,
);
assert.equal(makePruner({ completionTokens: Infinity })({ messages: [] }).contextBudget, 950);
assert.equal(makePruner({ completionTokens: 1200 })({ messages: [] }).contextBudget, 0);
const messages = [
  new HumanMessage('old question'),
  new AIMessage({
    content: '',
    tool_calls: [{ id: 'old', name: 'search', args: { q: 'old' } }],
    additional_kwargs: { reasoning_content: 'r'.repeat(350) },
  }),
  new ToolMessage({ content: 'old evidence '.repeat(40), tool_call_id: 'old' }),
  new AIMessage('old answer'),
  new HumanMessage('current question'),
  new AIMessage({
    content: '',
    tool_calls: [{ id: 'new', name: 'search', args: { q: 'current' } }],
  }),
  new ToolMessage({ content: 'current evidence', tool_call_id: 'new' }),
];
const result = makePruner({ completionTokens: 400 })({ messages });
assert.equal(result.contextBudget, 600);
assert(result.remainingContextTokens >= 0);
assert(result.context.some((m) => m.content === 'current question'));
const calls = new Set(result.context.flatMap((m) => (m.tool_calls || []).map((c) => c.id)));
const results = new Set(
  result.context.filter((m) => m.getType() === 'tool').map((m) => m.tool_call_id),
);
assert.deepEqual(calls, results, 'pruned history must preserve tool-call/result pairs');
assert(calls.has('new'));
assert(
  result.context.length < messages.length,
  'completion reservation must cause actual history pruning',
);

(async () => {
  const esm = await import(pathToFileURL(`${agents}/dist/esm/utils/tokens.mjs`).href);
  const ep = await import(pathToFileURL(`${agents}/dist/esm/messages/prune.mjs`).href);
  assert.equal(
    esm.getTokenCountForMessage(assistant({ reasoning_content: 'abc' }), chars),
    base + 3,
  );
  assert.equal(
    ep.createPruneMessages({
      maxTokens: 1000,
      completionTokens: 400,
      startIndex: 0,
      tokenCounter: measure,
      indexTokenCountMap: {},
    })({ messages: [] }).contextBudget,
    600,
  );
  console.log(
    'PASS: reasoning/aliases/duplicate blocks/accessor safety, completion reserve/default fallback, tool pairs, CJS+ESM',
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
