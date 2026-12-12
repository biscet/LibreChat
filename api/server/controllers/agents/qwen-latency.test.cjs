const assert = require('node:assert/strict');
const { test } = require('node:test');

test('only the configured completion URL and Qwen turns get slot assignments', async (t) => {
  const url = 'http://inference.invalid/v1/chat/completions';
  t.mock.method(globalThis, 'fetch', async (_input, init) => JSON.parse(init.body));
  const settings = {
    THUNDER_CHAT_COMPLETIONS_URL: url,
    THUNDER_QWEN_MODEL: 'test-model',
    THUNDER_QWEN_ENDPOINT: 'TestProvider',
    THUNDER_QWEN_PRESET: 'test-choice',
    THUNDER_DEFER_MCP_SERVERS: 'docs,reader',
  };
  for (const [key, value] of Object.entries(settings)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous == null) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const latency = require('./qwen-latency.cjs');
  const body = JSON.stringify({ model: 'test-model' });
  class Client {
    options = {
      agent: { endpoint: 'TestProvider', model: 'test-model', presearchPlan: {} },
      req: { body: { spec: 'test-choice', text: 'без поиска' } },
    };
    reviewMarkdown() {
      return fetch(url, { body });
    }
    chatCompletion(destination = url) {
      if (destination === 'review') {
        latency.mainFinished();
        return this.reviewMarkdown();
      }
      return fetch(destination, { body });
    }
    runMemory() {
      return fetch(url, { body });
    }
    titleConvo() {
      return fetch(url, { body });
    }
  }
  latency.wrapFetch();
  latency.instrument(Client);
  const client = new Client();
  assert.equal((await client.chatCompletion()).id_slot, 0);
  assert.equal(client.options.agent.presearchPlan, undefined);
  assert.equal((await client.titleConvo()).id_slot, 1);
  assert.equal((await client.chatCompletion('review')).id_slot, 1);
  assert.equal(
    (await client.chatCompletion('http://other.invalid/v1/chat/completions')).id_slot,
    undefined,
  );
  assert.equal((await fetch(url, { body })).id_slot, undefined);
  const explicit = { chose_mcp_reader: { defer_loading: false } };
  const options = latency.deferredOptions(client.options.req, client.options.agent, true, explicit);
  latency.deferCatalog(options, ['new_mcp_docs', 'chose_mcp_reader', 'other']);
  assert.deepEqual(options, { ...explicit, new_mcp_docs: { defer_loading: true } });
  client.options.agent.endpoint = 'Unrelated';
  assert.equal((await client.chatCompletion()).id_slot, undefined);
});
