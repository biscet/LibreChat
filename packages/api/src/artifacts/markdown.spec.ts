import { Providers } from '@librechat/agents';
import { ArtifactModes } from 'librechat-data-provider';
import { AIMessageChunk, HumanMessage } from '@librechat/agents/langchain/messages';
import type { BaseMessage } from '@librechat/agents/langchain/messages';
import { createMarkdownArtifactTool, VALIDATE_MARKDOWN_ARTIFACT } from './markdown';
import { createRun } from '~/agents/run';

const opening = ':::artifact{identifier="recipes" type="text/markdown" title="Recipes"}';
const fenced = (body: string) => [opening, '````markdown', body, '````', ':::'].join('\n');
const validDraft = fenced('# Satsivi\n\n[Recipe](https://example.com)');
const unfenced = [opening, '# Satsivi', ':::'].join('\n');

describe('Markdown artifact validation', () => {
  it.each([
    [unfenced, 'Line 2'],
    [validDraft.replace('" type', '"type'), 'Line 1'],
    [validDraft.slice(0, -3), 'End the artifact'],
    [fenced('# Heading\n\n```js\nconst x = 1;'), 'Close the code fence inside'],
    [fenced('# Heading\n\n::::\n\nMore text'), 'closes the artifact early'],
    [fenced(''), 'Add the complete Markdown body'],
  ])('returns actionable feedback for an incomplete draft (%#)', async (draft, diagnostic) => {
    const result = await createMarkdownArtifactTool().invoke({ draft });
    expect(result).toContain(diagnostic);
    expect(result).toContain('run this check again before answering');
  });

  it('accepts a Markdown artifact with a properly fenced code example', async () => {
    const draft = fenced('# Example\n\n```js\nconsole.log(1);\n```');
    await expect(createMarkdownArtifactTool().invoke({ draft })).resolves.toContain(
      'structure is valid',
    );
  });

  it('reports all suspect words in one pass, including the title, link labels and alt text', async () => {
    const draft = fenced(
      [
        '# Полло ал матtone',
        '[Cuрица](https://example.org/aбв)',
        '![Вкуcно](image.png)',
        '',
        'Получилось aromатно, а剩余酱汁 выпаривают.',
        'Кисinka в соусе.',
      ].join('\r\n'),
    ).replace('title="Recipes"', 'title="Рецептs"');
    const result = await createMarkdownArtifactTool().invoke({ draft });
    expect(result).toContain('Line 1: Рецептs');
    expect(result).toContain('Line 3: матtone');
    expect(result).toContain('Line 4: Cuрица');
    expect(result).toContain('Line 5: Вкуcно');
    expect(result).toContain('Line 7: aromатно');
    expect(result).toContain('Line 7: а剩余酱汁');
    expect(result).toContain('Line 8: Кисinka');
    expect(result).not.toContain('aбв');
    expect(result).not.toContain('structure is valid');
    expect(result).toContain('run this check again');
  });

  it('accepts distinct words, other languages, paths in links, and code verbatim', async () => {
    const draft = fenced(
      [
        'Курица по рецепту Serious Eats. Пример перевода — 剩余酱汁.',
        'API-клиент, Qwen4, iPhone, IT-компания, Москва / Moscow.',
        'Кислинка. Получилось ароматно, а оставшийся соус выпаривают.',
        '[Курица](https://example.org/путьabc) ![Фото](imgКурица.png)',
        'https://example.org/словоtest <https://example.org/ещёtest>',
        '[источник][ссылкаabc]',
        '',
        '[ссылкаabc]: https://example.org/тестabc',
        '',
        'Inline `testКод` and ``aа`b``.',
        '',
        '~~~js',
        'const mixedПеременная = 1;',
        '~~~',
        '',
        '    var кодExample;',
      ].join('\n'),
    );
    await expect(createMarkdownArtifactTool().invoke({ draft })).resolves.toContain(
      'structure is valid',
    );
  });

  it.each([
    'chicκen',
    'recеtte',
    'co菜oking',
    'Ελλaδα',
    'مرحbا',
    'שלוmם',
    'नमsते',
    'ข้อaมูล',
    'नमস্কার',
    '日本Ж語',
    '한Γ국어',
    'teაst',
    '中a文',
  ])('flags a script switch inside %s in ordinary prose', async (word) => {
    const draft = `First paragraph.\n\n${word}.`;
    const result = await createMarkdownArtifactTool().invoke({ draft, format: 'prose' });
    expect(result).toContain(`Line 3: ${word}`);
    expect(result).not.toMatch(/Cyrillic|Russian/);
  });

  it('allows diacritics, separate languages and customary script combinations', async () => {
    const draft = fenced(
      [
        'Cafe\u0301, Oʻzbek, हिन्दी, বাংলা, العَرَبِيَّة, שָׁלוֹם, Ελλάδα, ქართული.',
        '日本語のメニュー、OpenAIのAPI、iPhoneを使う。 我用Python写代码。AI模型。',
        '한국어와漢字, 서울시AI정책, 漢字ㄏㄢˋ, 台灣。',
        '[Recette](https://example.org/aβ) ![صورة](aあ.jpg) `fooΔtest`',
      ].join('\n'),
    );
    await expect(createMarkdownArtifactTool().invoke({ draft })).resolves.toContain(
      'structure is valid',
    );
  });

  it('reports the title and visible text without Cyrillic in an artifact', async () => {
    const draft = fenced('[chicκen](https://example.org/aβ) ![مرحbا](aあ.jpg)').replace(
      'title="Recipes"',
      'title="Rεcipes"',
    );
    const result = await createMarkdownArtifactTool().invoke({ draft });
    expect(result).toContain('Line 1: Rεcipes');
    expect(result).toContain('Line 3: chicκen');
    expect(result).toContain('Line 3: مرحbا');
    expect(result).not.toMatch(/aβ|aあ/);
  });

  it('checks ordinary prose on request without bypassing artifact validation', async () => {
    const tool = createMarkdownArtifactTool();
    const draft = 'Первый абзац.\n\nКисinka в соусе.';
    await expect(tool.invoke({ draft })).resolves.toContain('Line 1');
    await expect(tool.invoke({ draft, format: 'prose' })).resolves.toContain('Line 3: Кисinka');
    await expect(tool.invoke({ draft: 'Кислинка в соусе.', format: 'prose' })).resolves.toContain(
      'No mixed-script words',
    );
    await expect(tool.invoke({ draft: unfenced, format: 'prose' })).resolves.toContain('Line 2');
  });

  it('reports spelling and missing fences together on the first attempt', async () => {
    const tool = createMarkdownArtifactTool();
    const draft = [opening, '# Cuрица', 'Кисinka', ':::'].join('\n');
    const result = await tool.invoke({ draft });
    expect(result).toContain('Line 2: Wrap');
    expect(result).toContain('Line 2: Cuрица');
    expect(result).toContain('Line 3: Кисinka');
    expect(result).not.toContain('keep the draft as written');
    expect(result).not.toContain('End the artifact');
    await expect(tool.invoke({ draft: draft.slice(0, -3) })).resolves.toContain('End the artifact');
  });

  it('bounds feedback on repetitive output', async () => {
    const tool = createMarkdownArtifactTool();
    const word = 'а'.repeat(5000) + 'b';
    const result = await tool.invoke({ draft: fenced(word + '\nКисinka'.repeat(1000)) });
    expect(result).not.toContain(word);
    expect(result).toContain('Line 4: Кисinka');
    expect(result.length).toBeLessThan(800);
  });

  it('checks structure and spelling before collecting the final answer', async () => {
    const mixed = fenced('# Cuрица\n\nКисinka');
    const corrected = fenced('# Курица\n\nКислинка');
    jest.replaceProperty(process, 'env', { ...process.env, OPENAI_API_KEY: 'fixture' });
    const run = await createRun({
      signal: new AbortController().signal,
      streaming: false,
      streamUsage: false,
      tokenCounter: () => 1,
      agents: [
        {
          id: 'markdown-agent',
          name: 'Markdown agent',
          description: null,
          avatar: null,
          created_at: 0,
          provider: Providers.OPENAI,
          model: 'gpt-4o-mini',
          model_parameters: {
            temperature: null,
            maxContextTokens: null,
            max_context_tokens: null,
            max_output_tokens: null,
            top_p: null,
            frequency_penalty: null,
            presence_penalty: null,
          },
          artifacts: ArtifactModes.DEFAULT,
        },
      ],
    });
    const modelTurns: string[] = [];
    if (run.Graph == null) throw new Error('Missing graph');
    run.Graph.overrideModel = {
      invoke: async (messages: BaseMessage[]) => {
        const latest = messages[messages.length - 1];
        const feedback = latest?.getType() === 'tool' ? String(latest.content) : '';
        modelTurns.push(feedback);
        if (feedback.includes('structure is valid')) return new AIMessageChunk(corrected);
        const draft = feedback ? mixed : unfenced;
        return new AIMessageChunk({
          content: '',
          tool_calls: [
            {
              id: `check-${modelTurns.length}`,
              name: VALIDATE_MARKDOWN_ARTIFACT,
              args: { draft: feedback.includes('Cuрица') ? corrected : draft },
            },
          ],
        });
      },
    };

    await run.processStream(
      { messages: [new HumanMessage('Prepare a Markdown artifact')] },
      { configurable: { thread_id: 'check-markdown' }, version: 'v2' },
    );

    expect(modelTurns).toEqual([
      '',
      expect.stringContaining('Line 2'),
      expect.stringContaining('Line 3: Cuрица'),
      expect.stringContaining('structure is valid'),
    ]);
  });
});
