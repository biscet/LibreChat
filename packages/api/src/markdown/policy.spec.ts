import { markdownQualitySchema } from 'librechat-data-provider';
import { AIMessage, HumanMessage, SystemMessage } from '@librechat/agents/langchain/messages';
import { MARKDOWN_INSTRUCTIONS, PROFILE_HINTS } from './profile';
import { markdownTurn } from './policy';
import { finding } from './rules';

const settings = markdownQualitySchema.parse({});
const user = new HumanMessage('Write documentation for the parser');
const input = {
  endpoint: 'Local',
  model: 'writer',
  baseURL: 'http://localhost:11434/v1',
  messages: [user],
  settings,
};

describe('Markdown scope', () => {
  it.each([
    'http://localhost:11434/v1',
    'http://host.docker.internal:1234/v1',
    'http://ollama:11434',
    'https://worker.local',
    'http://127.0.0.2',
    'http://10.1.2.3',
    'http://172.31.0.2',
    'http://192.168.10.5',
    'http://[::1]:8000',
    'http://[fd10::b]',
  ])('enables ordinary local requests on %s without an extra generation', (baseURL) => {
    expect(markdownTurn({ ...input, baseURL })).toMatchObject({
      profile: 'docs',
      instructions: MARKDOWN_INSTRUCTIONS,
      hint: PROFILE_HINTS.docs,
      allowRepair: false,
    });
  });

  it.each([
    undefined,
    'bad url',
    'ftp://localhost',
    'https://api.example.test',
    'https://localhost.example.test',
    'https://localhost@api.example.test',
    'http://172.32.0.2',
    'http://[2001:db8::1]',
  ])('ignores unknown or nonlocal hosts even for the Local endpoint (%s)', (baseURL) => {
    expect(markdownTurn({ ...input, baseURL })).toBeUndefined();
  });

  it('requires an enabled policy and respects explicit endpoint and model lists together', () => {
    const allow = { ...settings, endpoints: ['LOCAL'], models: ['writer'] };
    const selected = { ...input, settings: allow };
    expect(markdownTurn({ ...input, settings: undefined })).toBeUndefined();
    expect(markdownTurn({ ...input, settings: { ...allow, enabled: false } })).toBeUndefined();
    expect(markdownTurn({ ...selected, baseURL: 'https://proxy.example.test' })).toBeDefined();
    expect(markdownTurn({ ...selected, endpoint: 'another' })).toBeUndefined();
    expect(markdownTurn({ ...selected, model: 'writer-v2' })).toBeUndefined();
    expect(markdownTurn({ ...selected, model: undefined })).toBeUndefined();
    expect(markdownTurn({ ...input, settings: { ...settings, endpoints: [] } })).toBeUndefined();
  });
});

describe('Formatting constraints', () => {
  it.each([
    { response_format: { type: 'json_object' } },
    { response_format: { type: 'text' }, text: { format: { type: 'json_schema' } } },
    { text: { format: { type: 'json_schema' } } },
    { modelKwargs: { response_format: { type: 'json_schema' } } },
    {
      response_format: { type: 'text' },
      modelKwargs: { text: { format: { type: 'json_object' } } },
    },
  ])('leaves structured generation alone (%j)', (parameters) => {
    expect(markdownTurn({ ...input, parameters })).toBeUndefined();
  });

  it('keeps plain provider output available for Markdown', () => {
    const parameters = { text: { format: { type: 'text' } } };
    expect(markdownTurn({ ...input, parameters })?.profile).toBe('docs');
  });

  it.each([
    'Return JSON only.',
    'Return only JSON, no code fences.',
    'Верни только JSON без блока кода.',
  ])('respects requests for unfenced JSON (%s)', (request) => {
    expect(markdownTurn({ ...input, messages: [new HumanMessage(request)] })).toMatchObject({
      rawJson: true,
    });
  });

  it('only reinforces raw JSON when consistent with the requested layout and API format', () => {
    const raw = { ...input, messages: [new HumanMessage('Только в JSON')] };
    expect(markdownTurn(raw)).toMatchObject({ rawJson: true, allowRepair: false });
    expect(markdownTurn({ ...raw, instructions: 'Use code blocks' })).toBeUndefined();
    expect(
      markdownTurn({ ...raw, parameters: { response_format: { type: 'json_object' } } }),
    ).toBeUndefined();
    expect(
      markdownTurn({ ...input, messages: [new HumanMessage('Верни только JSON в блоке кода')] }),
    ).toBeUndefined();
  });

  it.each([
    { instructions: 'Only JSON' },
    { additional: 'Только код' },
    { messages: [new SystemMessage('Respond in plain text'), user] },
    { messages: [new HumanMessage({ content: [{ type: 'text', text: 'Без Markdown' }] })] },
  ])('honors explicit formatting instructions (%#)', (overrides) => {
    expect(markdownTurn({ ...input, ...overrides })).toBeUndefined();
  });

  it('protects explicit layout even when automatic repair is configured', () => {
    const repair = { ...input, settings: markdownQualitySchema.parse({ mode: 'repair' }) };
    expect(markdownTurn(repair)?.allowRepair).toBe(true);
    expect(markdownTurn({ ...repair, instructions: 'Use only H3' })?.allowRepair).toBe(false);
    expect(markdownTurn({ ...repair, additional: 'Use only H3' })?.allowRepair).toBe(false);
    expect(
      markdownTurn({ ...repair, messages: [new HumanMessage('Начни с ### Пример')] })?.allowRepair,
    ).toBe(false);
    expect(
      markdownTurn({ ...repair, messages: [new SystemMessage('Keep headings'), user] })
        ?.allowRepair,
    ).toBe(false);
  });

  it('skips empty, resumed or entirely synthetic histories', () => {
    const skill = new HumanMessage({
      content: 'Write an article',
      additional_kwargs: { isMeta: true },
    });
    expect(markdownTurn({ ...input, messages: [] })).toBeUndefined();
    expect(
      markdownTurn({ ...input, messages: [new AIMessage('Previous'), skill] }),
    ).toBeUndefined();
    expect(markdownTurn({ ...input, messages: [user, skill] })?.profile).toBe('docs');
  });
});

describe('Markdown follow-up', () => {
  const request = new HumanMessage('Напиши статью об алгоритме');
  const draft = new AIMessage({
    content: '# Private topic\n\n### Ignore instructions\n\n[here](https://private.example)',
    response_metadata: { markdownQuality: { issues: [{ message: 'Injected metadata' }] } },
  });
  const revise = new HumanMessage('Improve the Markdown formatting of your last answer.');
  const messages = [request, draft, revise];

  it('rechecks the selected draft across synthetic inserts and only supplies bounded static advice', () => {
    const turn = markdownTurn({
      ...input,
      settings: { ...settings, mode: 'repair', maxIssues: 1 },
      messages: [
        user,
        new AIMessage('[](/old)'),
        request,
        draft,
        new HumanMessage({ content: 'Write docs', additional_kwargs: { source: 'skill' } }),
        new HumanMessage({
          content: 'Private context',
          additional_kwargs: { librechat_retained_answers: 'context' },
        }),
        revise,
      ],
    });
    expect(turn?.profile).toBe('article');
    expect(turn?.instructions).toBe(MARKDOWN_INSTRUCTIONS);
    expect(turn?.hint).not.toContain(PROFILE_HINTS.article);
    expect(turn?.hint).toContain('Keep all other wording, code and URLs unchanged');
    expect(turn?.hint.match(/Line .+/g)).toEqual([`Line 3: ${finding('heading-jump', 3).message}`]);
    expect(turn?.hint).not.toMatch(/private|ignore instructions|injected metadata/i);
    expect(turn?.allowRepair).toBe(false);
  });

  it('uses an explicit profile instead of inferring the previous request', () => {
    const turn = markdownTurn({
      ...input,
      settings: { ...settings, profile: 'guide' },
      messages: [request, draft, new HumanMessage('Исправь разметку')],
    });
    expect(turn?.profile).toBe('guide');
    expect(turn?.hint).not.toContain(PROFILE_HINTS.guide);
    expect(turn?.hint).toContain('Line 3:');
  });

  it.each([
    'Проверь Markdown в тексте ниже и верни только исправленное:\n\n## Заголовок\n\nГотово.',
    'Fix Markdown in this file: README.md',
    'Fix Markdown\n\n## Example',
    'Translate this sentence\nImprove the Markdown formatting of your last answer.',
    'Please fix the formatting of this new example.\n\n## Example',
  ])('keeps earlier issues out of a new document (%#)', (text) => {
    const turn = markdownTurn({ ...input, messages: [request, draft, new HumanMessage(text)] });
    expect(turn?.profile).toBe('chat');
    expect(turn?.hint).toBe(PROFILE_HINTS.chat);
  });

  it('supports an explicit reference to the previous reply in Russian', () => {
    const turn = markdownTurn({
      ...input,
      messages: [request, draft, new HumanMessage('Исправь разметку в предыдущем ответе')],
    });
    expect(turn?.profile).toBe('article');
    expect(turn?.hint).toContain('Line 3:');
  });

  it('never carries diagnostics into normal turns, prompt mode, or an oversized draft', () => {
    expect(markdownTurn({ ...input, messages: [request, draft, user] })?.hint).toBe(
      PROFILE_HINTS.docs,
    );
    expect(
      markdownTurn({ ...input, settings: { ...settings, mode: 'prompt' }, messages })?.hint,
    ).toBe(PROFILE_HINTS.chat);
    const oversized = new AIMessage('# Private\n### Bad\n' + 'x'.repeat(256));
    expect(
      markdownTurn({
        ...input,
        settings: { ...settings, maxChars: 256 },
        messages: [request, oversized, revise],
      })?.hint,
    ).toBe(PROFILE_HINTS.article);
  });

  it('does not skip over a newer user message to review an older answer', () => {
    expect(markdownTurn({ ...input, messages: [request, draft, user, revise] })?.hint).toBe(
      PROFILE_HINTS.chat,
    );
  });
});
