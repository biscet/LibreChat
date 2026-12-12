'use strict';
const { AsyncLocalStorage } = require('node:async_hooks');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const scope = new AsyncLocalStorage();
const transport = globalThis.fetch.bind(globalThis);
const audit = process.env.THUNDER_LATENCY_LOG;
const control = process.env.THUNDER_LATENCY_CANARY_FILE;
const wanted = process.env.THUNDER_QWEN_MODEL;
const endpoint = process.env.THUNDER_QWEN_ENDPOINT;
const preset = process.env.THUNDER_QWEN_PRESET;
const completionURL = process.env.THUNDER_CHAT_COMPLETIONS_URL;
const deferredServers = new Set(
  (process.env.THUNDER_DEFER_MCP_SERVERS || '')
    .split(',')
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean),
);
let installed = false;
let foreground = 0;
let idleSince = Date.now();
let publicBudgets = 0;
function record(row) {
  if (!audit) return;
  fs.appendFile(audit, JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n', () => {});
}
function turn(client, role) {
  const req = client.options?.req;
  const model = client.options?.agent?.model || req?.body?.model || client.model;
  const ep = client.options?.agent?.endpoint || req?.body?.endpoint;
  if (!wanted || !endpoint || model !== wanted || ep !== endpoint) return null;
  const canary = Boolean(
    control &&
      process.env.THUNDER_LATENCY_CANARY_USER_ID &&
      req?.user?.id === process.env.THUNDER_LATENCY_CANARY_USER_ID,
  );
  let mode = 'optimized';
  if (canary) {
    try {
      const v = JSON.parse(fs.readFileSync(control)).mode;
      if (['baseline', 'read-only-memory', 'optimized', 'untrimmed'].includes(v)) mode = v;
    } catch {
      // The canary file is optional. Keep the optimized default if it is unavailable.
    }
  }
  return { trace: randomUUID(), role, mode, canary, client };
}
function enter(ctx) {
  foreground++;
  let ended = false;
  ctx.finish = () => {
    if (ended) return;
    ended = true;
    if (--foreground === 0) idleSince = Date.now();
  };
}
async function quiet(signal) {
  // The second slot keeps an already-running helper from occupying the user's slot.
  while (foreground || Date.now() < idleSince + 1200) {
    await delay(100, undefined, signal ? { signal } : {});
  }
}
function mainFinished() {
  scope.getStore()?.finish?.();
}
function optimized(ctx) {
  return ctx?.mode === 'optimized' || ctx?.mode === 'untrimmed';
}
function skipPresearch(text) {
  // Limit the exception to an unambiguous final directive or a complete greeting.
  return (
    /(?:^|[\s,;.!?])(?:без (?:веб[- ]?)?поиска|не (?:ищи|ищите) в интернете|without (?:web )?search|do not (?:browse|search the web)|no web search)[.!?\s]*$/iu.test(
      text,
    ) ||
    /^(?:привет|здравствуй(?:те)?|доброе утро|добрый (?:день|вечер)|hi|hello)[.!?\s]*$/iu.test(text)
  );
}
function instrument(AgentClient) {
  const proto = AgentClient.prototype;
  const chat = proto.chatCompletion,
    memory = proto.runMemory,
    review = proto.reviewMarkdown,
    title = proto.titleConvo;
  proto.chatCompletion = async function (...args) {
    const ctx = turn(this, 'foreground');
    if (!ctx) return chat.apply(this, args);
    // A first-turn tool presearch runs before the model can respect an explicit opt-out.
    // Never alter the configured research/search policy for ordinary factual questions.
    const request = this.options?.req?.body;
    if (
      ctx.mode === 'optimized' &&
      preset &&
      request?.spec === preset &&
      this.options.agent?.presearchPlan
    ) {
      const text = typeof request.text === 'string' ? request.text.trim() : '';
      if (skipPresearch(text)) {
        this.options.agent = { ...this.options.agent, presearchPlan: undefined };
        record({
          event: 'presearch_skipped',
          role: 'foreground',
          trace: ctx.trace,
          mode: ctx.mode,
          canary: ctx.canary,
        });
      }
    }
    enter(ctx);
    try {
      return await scope.run(ctx, () => chat.apply(this, args));
    } finally {
      ctx.finish();
    }
  };
  proto.runMemory = function (...args) {
    const ctx = scope.getStore();
    if (!ctx) return memory.apply(this, args);
    if (ctx.mode === 'read-only-memory') return Promise.resolve();
    return scope.run({ ...ctx, role: 'memory' }, () => memory.apply(this, args));
  };
  proto.reviewMarkdown = function (...args) {
    const ctx = scope.getStore();
    if (!ctx) return review.apply(this, args);
    return scope.run({ ...ctx, role: 'markdown-repair' }, () => review.apply(this, args));
  };
  proto.titleConvo = function (...args) {
    const ctx = turn(this, 'title');
    return ctx ? scope.run(ctx, () => title.apply(this, args)) : title.apply(this, args);
  };
}
const native = process.env.THUNDER_INPUT_TOKENS_URL;
async function count(payload) {
  const res = await transport(native, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw Error('count HTTP ' + res.status);
  const n = (await res.json()).input_tokens;
  if (!Number.isSafeInteger(n) || n < 0) throw Error('invalid count');
  return n;
}
async function budget(payload, memories, tag) {
  const messages = payload.messages;
  if (!Array.isArray(messages)) return;
  const user = messages.findLastIndex((m) => m.role === 'user');
  if (user < 0) return;
  const empty = { role: 'user', content: '' };
  const sys = messages.filter((m) => m.role === 'system' || m.role === 'developer');
  const strip = (m) => {
    if (typeof m.content !== 'string') return m;
    let s = m.content;
    for (const memory of memories) if (memory) s = s.split(memory).join('');
    return { ...m, content: s };
  };
  const base = { ...payload, stream: false };
  delete base.tools;
  delete base.tool_choice;
  const withTools = payload.tools ? { tools: payload.tools } : {};
  const prior = messages.map((m, i) =>
    i === user || m.role === 'tool' ? { ...m, content: '' } : m,
  );
  const stages = [
    ['template', { ...base, messages: [empty] }],
    ['instructions', { ...base, messages: [...sys.map(strip), empty] }],
    ['system_memory', { ...base, messages: [...sys, empty] }],
    ['tool_schemas', { ...base, ...withTools, messages: [...sys, empty] }],
    ['history_and_role_wrappers', { ...base, ...withTools, messages: prior }],
    [
      'tool_results',
      {
        ...base,
        ...withTools,
        messages: messages.map((m, i) => (i === user ? { ...m, content: '' } : m)),
      },
    ],
    ['last_user', { ...base, ...withTools, messages }],
  ];
  const tokens = {};
  let last = 0;
  for (const [name, body] of stages) {
    const n = await count(body);
    tokens[name] = n - last;
    last = n;
  }
  record({
    ...tag,
    event: 'budget',
    tokens,
    total: last,
    tool_count: payload.tools?.length || 0,
    tool_names: (payload.tools || []).map((t) => t.function?.name).filter(Boolean),
    memory_sections: memories.length,
  });
}
function wrapFetch() {
  if (installed || !completionURL) return;
  const destination = new URL(completionURL).href;
  installed = true;
  globalThis.fetch = async function (input, init) {
    const ctx = scope.getStore();
    const rawUrl = typeof input === 'string' ? input : (input?.href ?? input?.url);
    if (!ctx || !rawUrl || !init || typeof init.body !== 'string') return transport(input, init);
    let url;
    try {
      url = new URL(rawUrl);
    } catch {
      return transport(input, init);
    }
    if (url.href !== destination) return transport(input, init);
    let p;
    try {
      p = JSON.parse(init.body);
    } catch {
      return transport(input, init);
    }
    if (p?.model !== wanted) return transport(input, init);
    const tag = { trace: ctx.trace, role: ctx.role, mode: ctx.mode, canary: ctx.canary };
    const slot = optimized(ctx) && ctx.role !== 'foreground' ? 1 : 0;
    const started = Date.now();
    if (optimized(ctx) && ctx.role !== 'foreground') await quiet(init.signal);
    if (
      audit &&
      native &&
      ctx.role === 'foreground' &&
      !ctx.profiled &&
      (ctx.canary || publicBudgets < 2)
    ) {
      ctx.profiled = true;
      if (!ctx.canary) publicBudgets++;
      const memories = (ctx.client?.modelBoundMemoryContexts || []).filter(
        (s) => typeof s === 'string',
      );
      // Counting uses the native CPU tokenizer. Run it after admitting the inference call.
      const job = () =>
        budget(p, memories, tag).catch((e) =>
          record({ ...tag, event: 'budget_error', error: e.name }),
        );
      const timer = setTimeout(job, 2500);
      timer.unref();
    }
    record({ ...tag, event: 'send', slot, wait_ms: Date.now() - started });
    return transport(input, { ...init, body: JSON.stringify({ ...p, id_slot: slot }) });
  };
}
module.exports = { instrument, mainFinished, wrapFetch, turn, skipPresearch };

// Preserve explicit per-tool policies when a deployment opts into server-wide deferral.
function deferredOptions(req, agent, enabled, existing) {
  const ctx = turn({ options: { req, agent } }, 'foreground');
  if (!enabled || !ctx || ctx.mode !== 'optimized' || !preset || req?.body?.spec !== preset)
    return null;
  return { ...existing };
}
function deferCatalog(options, tools) {
  if (!options) return;
  for (const name of tools) {
    if (
      typeof name === 'string' &&
      name.includes('_mcp_') &&
      deferredServers.has(name.slice(name.lastIndexOf('_mcp_') + 5).toLowerCase()) &&
      !Object.hasOwn(options, name)
    )
      options[name] = { defer_loading: true };
  }
}
module.exports.deferredOptions = deferredOptions;
module.exports.deferCatalog = deferCatalog;
