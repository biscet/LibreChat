import {
  ArtifactModes,
  FileSources,
  markdownQualitySchema,
  ContentTypes,
} from 'librechat-data-provider';
import {
  Providers,
  GraphEvents,
  createContentAggregator,
  ChatModelStreamHandler,
  ModelEndHandler,
  formatAgentMessages,
} from '@librechat/agents';
import type { MarkdownQuality, TMessageContentParts } from 'librechat-data-provider';
import { MARKDOWN_INSTRUCTIONS, PROFILE_HINTS } from './profile';
import { generateArtifactsPrompt } from '~/prompts/artifacts';
import { finishMarkdownReview } from './runtime';
import { createRun } from '~/agents/run';

const draft = '## Private title\n\n#### Topic\n\nKeep [URL](https://example.test/) and `code`.';

async function generate({
  mode = 'feedback',
  source = draft,
  correction = '[2]',
  request = 'Write documentation',
  previous,
  modelKwargs,
  reasoning,
  streaming = true,
  abort = false,
  failure,
  artifacts,
  changed = false,
  baseURL = 'http://host.docker.internal:1234/v1',
}: {
  mode?: MarkdownQuality['mode'];
  source?: string;
  correction?: string;
  request?: string;
  previous?: string;
  modelKwargs?: Record<string, unknown>;
  reasoning?: { effort: 'none' };
  streaming?: boolean;
  abort?: boolean;
  failure?: 'timeout' | 'provider';
  artifacts?: ArtifactModes;
  changed?: boolean;
  baseURL?: string;
} = {}) {
  const { contentParts, aggregateContent } = createContentAggregator();
  const controller = new AbortController();
  const { signal } = controller;
  const usage = jest.fn();
  const requests: Record<string, unknown>[] = [];
  const deltas: string[] = [];
  const network = jest.fn(async (_input, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    if (requests.length > 1 && failure === 'timeout') {
      return new Promise<Response>((_, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      });
    }
    if (requests.length > 1 && failure === 'provider')
      return new Response('Error', { status: 500 });
    const response = requests.length === 1 ? source : correction;
    const shared = { id: 'markdown-fixture', model: 'fixture', created: 1 };
    if (body.stream) {
      const events = [response.slice(0, 5), response.slice(5), ''].map(
        (content, index) =>
          'data: ' +
          JSON.stringify({
            ...shared,
            object: 'chat.completion.chunk',
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content },
                finish_reason: index === 2 ? 'stop' : null,
              },
            ],
          }) +
          '\n\n',
      );
      return new Response(events.join('') + 'data: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    return Response.json({
      ...shared,
      object: 'chat.completion',
      choices: [
        { index: 0, message: { role: 'assistant', content: response }, finish_reason: 'stop' },
      ],
      usage: { prompt_tokens: 70, completion_tokens: 3, total_tokens: 73 },
    });
  });
  const { messages } = formatAgentMessages([
    ...(previous
      ? [
          { role: 'user', content: 'Write documentation' },
          { role: 'assistant', content: previous },
        ]
      : []),
    { role: 'user', content: request },
  ]);
  const agent = {
    id: 'writer',
    name: 'Writer',
    provider: Providers.OPENAI,
    endpoint: 'Local',
    instructions: 'Answer in Russian.',
    avatar: null,
    description: null,
    created_at: 0,
    artifacts,
    additional_instructions: artifacts
      ? (generateArtifactsPrompt({ endpoint: Providers.OPENAI, artifacts }) ?? '')
      : '',
    model: 'fixture',
    model_parameters: {
      apiKey: 'fixture',
      model: 'fixture',
      configuration: { baseURL, fetch: network },
      modelKwargs,
      reasoning,
      temperature: null,
      maxContextTokens: null,
      max_context_tokens: null,
      max_output_tokens: null,
      top_p: null,
      frequency_penalty: null,
      presence_penalty: null,
    },
  };
  const handle = (event: string, data: unknown) => {
    aggregateContent({ event, data } as Parameters<typeof aggregateContent>[0]);
    if (event === GraphEvents.ON_MESSAGE_DELTA) deltas.push(JSON.stringify(data));
  };
  const run = await createRun({
    signal,
    messages,
    agents: [agent],
    streaming,
    streamUsage: false,
    appConfig: {
      config: {},
      fileStrategy: FileSources.local,
      imageOutputType: 'png',
      markdownQuality: markdownQualitySchema.parse({ mode, repairTimeoutMs: failure ? 250 : 5000 }),
    },
    tokenCounter: () => 1,
    customHandlers: {
      [GraphEvents.CHAT_MODEL_END]: new ModelEndHandler([]),
      [GraphEvents.CHAT_MODEL_STREAM]: new ChatModelStreamHandler(),
      [GraphEvents.ON_RUN_STEP]: { handle },
      [GraphEvents.ON_MESSAGE_DELTA]: { handle },
      [GraphEvents.ON_RUN_STEP_COMPLETED]: { handle },
    },
  });
  await run.processStream(
    { messages },
    { configurable: { thread_id: 'md-fixture' }, version: 'v2', signal },
  );
  const parts = contentParts as TMessageContentParts[];
  expect(parts).toMatchObject([{ type: ContentTypes.TEXT, text: source }]);
  if (abort) controller.abort();
  if (changed) parts.push({ type: ContentTypes.TEXT, text: 'Different turn' });
  const metadata = await finishMarkdownReview(run, parts, signal, usage);
  expect(await finishMarkdownReview(run, parts, signal, usage)).toBeUndefined();
  return { metadata, parts, requests, deltas, usage };
}

describe('Markdown from the real agent graph through native chat finalization', () => {
  it.each([true, false])(
    'checks the final answer without a second request (stream=%s)',
    async (streaming) => {
      const { metadata, parts, requests, deltas } = await generate({ streaming });
      expect(requests).toHaveLength(1);
      expect(JSON.stringify(requests[0].messages)).toContain('Answer in Russian.');
      expect(JSON.stringify(requests[0].messages)).toContain(MARKDOWN_INSTRUCTIONS);
      expect(JSON.stringify(requests[0].messages)).toContain(PROFILE_HINTS.docs);
      if (streaming) expect(deltas.length).toBeGreaterThan(0);
      expect(parts).toMatchObject([{ text: draft }]);
      expect(metadata?.markdownQuality).toEqual({
        profile: 'docs',
        repaired: false,
        issues: [{ code: 'heading-jump', line: 3, severity: 'error' }],
      });
    },
  );

  it('repairs markers once, preserving the original stream, pricing and content', async () => {
    const { metadata, parts, requests, deltas, usage } = await generate({ mode: 'repair' });
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({ model: 'fixture', max_tokens: 32 });
    expect(requests[1].tools).toBeUndefined();
    expect(requests[1].stream).toBeFalsy();
    const prompt = JSON.stringify(requests[1].messages);
    expect(prompt).toContain('heading-jump');
    expect(prompt).not.toMatch(/Private|example.test|Write documentation|Answer in Russian/);
    expect(deltas.join('')).not.toContain('[2]');
    expect(metadata?.markdownQuality).toEqual({ profile: 'docs', repaired: true, issues: [] });
    expect(parts).toMatchObject([{ text: draft.replace('####', '##') }]);
    expect(usage).toHaveBeenCalledTimes(1);
    expect(usage.mock.calls[0][1]).toBe('fixture');
    expect(usage.mock.calls[0][2]()).toMatchObject({ completionText: '[2]' });
  });

  it.each([
    [
      { chat_template_kwargs: { enable_thinking: false, other: 'ignored' } },
      { chat_template_kwargs: { enable_thinking: false } },
    ],
    [{ reasoning_effort: 'none' }, { reasoning_effort: 'none' }],
    [{ reasoning: { enabled: false } }, { reasoning: { enabled: false } }],
  ])(
    'preserves explicit thinking opt-outs on the marker call (%#)',
    async (modelKwargs, expected) => {
      const { requests, metadata, parts } = await generate({
        mode: 'repair',
        modelKwargs,
        correction: '3',
      });
      expect(requests[1]).toMatchObject(expected);
      expect(JSON.stringify(requests[1])).not.toContain('ignored');
      expect(metadata?.markdownQuality.repaired).toBe(true);
      expect(parts).toMatchObject([{ text: draft.replace('####', '###') }]);
    },
  );

  it('keeps the same scalar effort on the foreground and marker requests', async () => {
    const { requests } = await generate({ mode: 'repair', reasoning: { effort: 'none' } });
    expect(requests).toHaveLength(2);
    for (const body of requests) {
      expect(body).toMatchObject({ reasoning_effort: 'none' });
      expect(body).not.toHaveProperty('reasoning');
    }
  });

  it('reinforces raw JSON without attaching Markdown or artifact instructions', async () => {
    const { requests, metadata } = await generate({
      request: 'Сколько будет 17 + 25? Ответь только в JSON с полем sum.',
      mode: 'repair',
      artifacts: ArtifactModes.DEFAULT,
      source: '{"sum":42}',
    });
    expect(requests).toHaveLength(1);
    const prompt = JSON.stringify(requests[0]);
    expect(prompt).not.toContain('validate_markdown_artifact');
    expect(prompt).not.toContain('# Artifacts');
    expect(prompt).not.toContain(MARKDOWN_INSTRUCTIONS);
    expect(prompt).toContain('Return raw JSON only');
    expect(metadata).toBeUndefined();
  });

  it('keeps prompt-only runs free of an artifact tool and feedback', async () => {
    const { metadata, requests } = await generate({
      mode: 'prompt',
      artifacts: ArtifactModes.DEFAULT,
    });
    expect(metadata).toBeUndefined();
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests[0])).not.toContain('validate_markdown_artifact');
    expect(JSON.stringify(requests[0].messages)).toContain(MARKDOWN_INSTRUCTIONS);
  });

  it('sends bounded line advice with a user revision on the selected branch', async () => {
    const { requests, metadata } = await generate({
      mode: 'repair',
      previous: draft,
      request:
        'Improve the Markdown formatting of your last answer. Preserve its language, meaning, code and URLs. Return only the revised answer.',
      source: draft.replace('####', '###'),
    });
    expect(requests).toHaveLength(1);
    const prompt = JSON.stringify(requests[0].messages);
    expect(prompt).not.toContain(PROFILE_HINTS.docs);
    expect(prompt).toContain('Edit the previous answer only as listed');
    expect(prompt).toContain('Line 3: Use the next heading level');
    expect(prompt.match(/Private title/g)).toHaveLength(1);
    expect(metadata).toBeUndefined();
  });

  it('supports optional artifact validation without disabling marker repair', async () => {
    const { metadata, requests } = await generate({
      mode: 'repair',
      artifacts: ArtifactModes.DEFAULT,
    });
    expect(JSON.stringify(requests[0].messages)).toContain(
      'may call validate_markdown_artifact once',
    );
    expect(metadata?.markdownQuality.repaired).toBe(true);
    expect(requests).toHaveLength(2);
  });

  it.each(['timeout', 'provider'] as const)(
    'leaves the answer intact on %s and does not retry',
    async (failure) => {
      const { metadata, parts, requests } = await generate({ mode: 'repair', failure });
      expect(metadata?.markdownQuality.repaired).toBe(false);
      expect(parts).toMatchObject([{ text: draft }]);
      expect(requests).toHaveLength(2);
    },
  );

  it.each([
    { source: 'OK' },
    { source: '[here](/doc)' },
    { source: 'x'.repeat(24001) },
    { abort: true },
    { changed: true },
  ])(
    'does not try to repair clean, advisory, oversized or interrupted turns (%#)',
    async (input) => {
      const { requests } = await generate({ mode: 'repair', ...input });
      expect(requests).toHaveLength(1);
    },
  );

  it('resolves unambiguous markers locally without generating any more tokens', async () => {
    const source = '# Intro\n### Topic\n\n~~~ts\nconst x = 1;';
    const { parts, metadata, requests, usage } = await generate({ mode: 'repair', source });
    expect(requests).toHaveLength(1);
    expect(usage).not.toHaveBeenCalled();
    expect(parts).toMatchObject([{ text: source.replace('###', '##') + '\n~~~' }]);
    expect(metadata?.markdownQuality.repaired).toBe(true);
  });

  it('keeps the original and accounts for rejected replies', async () => {
    const { parts, metadata, usage } = await generate({
      mode: 'repair',
      correction: 'New content',
    });
    expect(parts).toMatchObject([{ text: draft }]);
    expect(metadata?.markdownQuality.repaired).toBe(false);
    expect(usage).toHaveBeenCalledTimes(1);
  });

  it.each([{ request: 'Только JSON' }, { baseURL: 'https://cloud.example.test/v1' }])(
    'leaves external routes and strict formats alone (%#)',
    async (options) => {
      const { requests, metadata } = await generate({ mode: 'repair', ...options });
      expect(requests).toHaveLength(1);
      expect(JSON.stringify(requests[0].messages)).not.toContain(MARKDOWN_INSTRUCTIONS);
      expect(metadata).toBeUndefined();
    },
  );
});
