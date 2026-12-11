const assert = require('node:assert/strict');
const root =
  process.env.LIBRECHAT_NODE_MODULES ||
  require('node:path').resolve(__dirname, '../../node_modules');
const { getOpenAILLMConfig } = require(`${root}/@librechat/api`);
const { ChatOpenAI } = require(`${root}/@langchain/openai`);
const { HumanMessage } = require(`${root}/@librechat/agents/dist/cjs/langchain/messages.cjs`);
const { llmConfig } = getOpenAILLMConfig({
  apiKey: 'offline-test',
  streaming: true,
  endpoint: 'Bifrost',
  baseURL: 'http://offline.invalid/v1',
  modelOptions: { model: 'qwen3.8-27b-q6k' },
  addParams: { streamUsage: true },
});
assert.equal(llmConfig.streamUsage, true);
assert(Object.hasOwn(llmConfig, 'streamUsage'), 'createRun must see an explicit opt-in');
let captured;
const model = new ChatOpenAI({
  ...llmConfig,
  configuration: {
    baseURL: 'http://offline.invalid/v1',
    fetch: async (_url, init) => {
      captured = JSON.parse(init.body);
      const shared = {
        id: 'offline',
        object: 'chat.completion.chunk',
        created: 0,
        model: 'qwen3.8-27b-q6k',
      };
      const events = [
        {
          ...shared,
          choices: [{ index: 0, delta: { role: 'assistant', content: 'OK' }, finish_reason: null }],
        },
        { ...shared, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        {
          ...shared,
          choices: [],
          usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
        },
      ];
      return new Response(
        events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    },
  },
});
(async () => {
  let usage;
  for await (const chunk of await model.stream([new HumanMessage('offline')])) {
    if (chunk.usage_metadata) usage = chunk.usage_metadata;
  }
  assert.equal(captured.stream_options.include_usage, true);
  assert.equal(usage.input_tokens, 100);
  assert.equal(usage.output_tokens, 10);
  console.log(
    'PASS: endpoint addParams.streamUsage survives normalization, real SDK sends include_usage and decodes usage',
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
