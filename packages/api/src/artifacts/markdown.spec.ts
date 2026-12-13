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

  it('rechecks only visible words, preserving Markdown, the wrapper, code and URLs byte for byte', async () => {
    const tool = createMarkdownArtifactTool();
    const draft =
      '\r\n' +
      fenced(
        [
          '📝 [chicκen](https://example.org/chicκen) and ![recеtte](recеtte.jpg)',
          '',
          'На ужин Cuрица, а剩余酱汁 выпарим.',
          '',
          '`Cuрица`',
          '~~~js',
          'const sample = "chicκen";',
          '~~~',
        ].join('\n'),
      ).replaceAll('\n', '\r\n') +
      '\r\n';
    const initial = await tool.invoke({ draft });
    expect(initial).toContain('revision=1');
    expect(initial).toContain('exactly 4');
    const result = await tool.invoke({
      revision: 1,
      replacements: ['chicken', 'recette', 'курица', 'а оставшийся соус'],
    });
    const corrected = draft
      .replace('[chicκen]', '[chicken]')
      .replace('![recеtte]', '![recette]')
      .replace('Cuрица, а剩余酱汁', 'курица, а оставшийся соус');
    expect(result).toContain('Check passed');
    expect(result.endsWith(corrected)).toBe(true);
  });

  it('uses paragraph evidence for casing and spelling without imposing a language', async () => {
    const tool = createMarkdownArtifactTool();
    const draft = 'На ужин Cuрица. Лёгкая кислинка. Кисinka важна.\n\nServe chicκen.';
    const result = await tool.invoke({ draft, format: 'prose' });
    expect(result).toContain('mid-sentence');
    expect(result).toContain('кислинка');
    const corrected = await tool.invoke({
      revision: 1,
      replacements: ['курица', 'Кислинка', 'chicken'],
    });
    expect(corrected).toContain(
      'На ужин курица. Лёгкая кислинка. Кислинка важна.\n\nServe chicken.',
    );
  });

  it('confirms just the uncertain repairs at the updated offsets and rechecks the exact artifact', async () => {
    const tool = createMarkdownArtifactTool();
    const draft = fenced(
      '🍋 а剩余酱汁 выпарим. На ужин Cuрица. Лёгкая кислинка. Кисinka важна.\n\n' +
        '[Источник](https://example.org/Кисинка) и `Курица`.',
    );
    await tool.invoke({ draft });
    const result = await tool.invoke({
      revision: 1,
      replacements: ['а оставшийся маринад', 'Курица', 'Кисинка'],
    });
    expect(result).toContain('Line 3: “Курица” → “курица”');
    expect(result).toContain('“Кисинка” → “Кислинка”');
    expect(result).toContain('“кислинка” with “л”');
    expect(result).toContain('revision=2');
    expect(result).toContain('replacements=["курица","Кислинка"]');
    expect(result).not.toContain('Check passed');
    const edits = { revision: 2, replacements: ['курица', 'Кислинка'] };
    await expect(tool.invoke({ ...edits, revision: 1 })).resolves.toContain('No matching');
    await expect(tool.invoke({ ...edits, replacements: ['курица', 'Лимон'] })).resolves.toContain(
      'Invalid',
    );
    const answer = await tool.invoke(edits);
    const expected = draft
      .replace('а剩余酱汁', 'а оставшийся маринад')
      .replace('Cuрица', 'курица')
      .replace('Кисinka', 'Кислинка');
    expect(answer.endsWith(expected)).toBe(true);
    await expect(tool.invoke(edits)).resolves.toContain('No matching');
  });

  it.each([
    ['The delivery address. Check the addrеss.', 'adress', 'address'],
    ['Voici la recette. Cette recеtte est facile.', 'recete', 'recette'],
    ['Vuelve mañana. Vuelve mañаna.', 'mañna', 'mañana'],
    ['Το καλάθι. Το καλaθι.', 'καάθι', 'καλάθι'],
  ])('offers a unique missing internal letter in %s', async (draft, replacement, alternative) => {
    const tool = createMarkdownArtifactTool();
    await tool.invoke({ draft, format: 'prose' });
    const response = await tool.invoke({ revision: 1, replacements: [replacement] });
    expect(response).toContain(`“${replacement}” → “${alternative}”`);
  });

  it('allows declining a suggestion for a name without asking again', async () => {
    const tool = createMarkdownArtifactTool();
    await tool.invoke({ draft: 'Наш город Moсква.', format: 'prose' });
    const result = await tool.invoke({ revision: 1, replacements: ['Москва'] });
    expect(result).toContain('revision=2');
    const answer = await tool.invoke({ revision: 2, replacements: ['Москва'] });
    expect(answer.endsWith('Наш город Москва.')).toBe(true);
    expect(answer).not.toContain('revision=');
  });

  it.each([
    ['Meet Alеx.', 'Alex'],
    ['Wir kaufen Brоt.', 'Brot'],
    ['Моя страна Pоссия.', 'Россия'],
    ['The repоrt matches other reports.', 'report'],
    ['A dessert is sweet. A deѕert is dry.', 'desert'],
    ['The addrеss.\n\nCheck the address.', 'adress'],
    ['See `address` and [page](https://example.org/address) for the addrеss.', 'adress'],
    ['An addrеss, an adress and an address.', 'adress'],
    ['Check the abсdе between abxcde and abycde.', 'abcde'],
    ['Use OpеnAI and Python.', 'OpenAI'],
  ])('does not ask for a decision without clear evidence in %s', async (draft, replacement) => {
    const tool = createMarkdownArtifactTool();
    const response = await tool.invoke({ draft, format: 'prose' });
    expect(response).toContain('revision=1');
    const answer = await tool.invoke({ revision: 1, replacements: [replacement] });
    expect(answer).toContain('Check passed');
    expect(answer).not.toContain('revision=');
  });

  it('keeps the rest of unspaced text and checks the requested format', async () => {
    const tool = createMarkdownArtifactTool();
    const draft = '私は日本Ж語を勉強しています。OpenAIのAPIを使います。';
    const feedback = await tool.invoke({ draft, format: 'prose' });
    expect(feedback).toContain('Line 1: 日本Ж語');
    expect(feedback).not.toContain('を勉強');
    const edits = { revision: 1, replacements: ['日本語'] };
    await expect(tool.invoke({ ...edits, format: 'artifact' })).resolves.toContain('No matching');
    await expect(tool.invoke({ ...edits, format: 'prose' })).resolves.toContain(
      draft.replace('Ж', ''),
    );
    await tool.invoke({ draft: '语句中间Ж有多余的字符', format: 'prose' });
    await expect(tool.invoke({ revision: 3, replacements: ['语句'] })).resolves.toContain(
      'Invalid replacement list',
    );
  });

  it('checks revised words again and supersedes the old revision', async () => {
    const tool = createMarkdownArtifactTool();
    await tool.invoke({ draft: 'A chicκen dish.', format: 'prose' });
    const next = await tool.invoke({ revision: 1, replacements: ['сhicken'] });
    expect(next).toContain('Line 1: сhicken');
    expect(next).toContain('revision=2');
    await expect(tool.invoke({ revision: 1, replacements: ['old'] })).resolves.toContain(
      'No matching',
    );
    await expect(tool.invoke({ revision: 2, replacements: ['chicken'] })).resolves.toContain(
      'A chicken dish.',
    );
    await expect(tool.invoke({ revision: 2, replacements: ['old'] })).resolves.toContain(
      'No matching',
    );
  });

  it('isolates pending text across tools and expires it on a new full check', async () => {
    const tool = createMarkdownArtifactTool();
    const other = createMarkdownArtifactTool();
    const edit = { revision: 1, replacements: ['chicken'] };
    await tool.invoke({ draft: 'First chicκen.', format: 'prose' });
    await expect(other.invoke(edit)).resolves.toContain('No matching');
    await tool.invoke({ draft: unfenced });
    await expect(tool.invoke(edit)).resolves.toContain('No matching');
    await expect(tool.invoke({ draft: validDraft, ...edit })).resolves.toContain('No matching');
    await expect(tool.invoke({})).resolves.toContain('complete draft');
  });

  it('accepts a redundant original draft but rejects conflicting text and ends no-op rechecks', async () => {
    const tool = createMarkdownArtifactTool();
    const draft = 'A chicκen dish.';
    const args = { revision: 1, replacements: ['chicken'] };
    await tool.invoke({ draft, format: 'prose' });
    await expect(tool.invoke({ ...args, draft: 'Another chicκen.' })).resolves.toContain(
      'No matching',
    );
    await expect(tool.invoke({ ...args, draft })).resolves.toContain('A chicken dish.');
    await tool.invoke({ draft, format: 'prose' });
    const unchanged = { revision: 3, replacements: ['chicκen'] };
    await expect(tool.invoke(unchanged)).resolves.toContain('No changes applied');
    await expect(tool.invoke(unchanged)).resolves.toContain('No matching');
  });

  it('rejects partial, oversized or structural edits without mutating the draft', async () => {
    const tool = createMarkdownArtifactTool();
    await tool.invoke({ draft: fenced('Cuрица') });
    for (const replacements of [
      [],
      ['a', 'b'],
      [''],
      ['a'.repeat(49)],
      ['[a](b)'],
      ['a\n:::'],
      ['`a`'],
    ]) {
      await expect(tool.invoke({ revision: 1, replacements })).resolves.toContain(
        'Invalid replacement list',
      );
    }
    await expect(tool.invoke({ revision: 1, replacements: ['Курица'] })).resolves.toContain(
      fenced('Курица'),
    );
  });

  it('shows distinct words after many repeats and asks for a full draft when edits are ambiguous', async () => {
    const tool = createMarkdownArtifactTool();
    const result = await tool.invoke({ draft: fenced('Cuрица\n'.repeat(20) + 'chicκen') });
    expect(result.match(/Cuрица/g)).toHaveLength(1);
    expect(result).toContain('Line 23: chicκen');
    expect(result).not.toContain('revision=');
    expect(result).toContain('complete draft');
  });

  it.each([
    fenced('&#67;uрица'),
    fenced('Cuрица &amp; text'),
    fenced('[Cuрица][]\n\n[Cuрица]: https://example.org'),
    fenced('![Cuрица]\n\n[Cuрица]: https://example.org'),
    fenced('ordinary body').replace('Recipes', 'Rεcipes'),
    fenced('аa аb аc аd аe аf аg аh аi'),
    fenced('а'.repeat(49) + 'b'),
  ])(
    'falls back to a complete recheck for non-verbatim or incomplete findings (%#)',
    async (draft) => {
      const tool = createMarkdownArtifactTool();
      const result = await tool.invoke({ draft });
      expect(result).toContain('complete draft');
      expect(result).not.toContain('revision=');
      await expect(tool.invoke({ revision: 1, replacements: ['a'] })).resolves.toContain(
        'No matching',
      );
    },
  );

  it.each(['complete draft', 'word edits', 'word confirmation'])(
    'checks structure and spelling in the graph using %s',
    async (mode) => {
      const mixed = fenced('# Cuрица\n\nЛёгкая кислинка. Кисinka важна.');
      const corrected = fenced('# Курица\n\nЛёгкая кислинка. Кислинка важна.');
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
          if (feedback.includes('structure is valid') || feedback.includes('Check passed'))
            return new AIMessageChunk(corrected);
          const draft = feedback ? mixed : unfenced;
          let args: { draft: string } | { revision: number; replacements: string[] } = { draft };
          if (feedback.includes('revision=3')) {
            args = { revision: 3, replacements: ['Кислинка'] };
          } else if (feedback.includes('Cuрица')) {
            const spelling = mode === 'word confirmation' ? 'Кисинка' : 'Кислинка';
            args =
              mode === 'complete draft'
                ? { draft: corrected }
                : { revision: 2, replacements: ['Курица', spelling] };
          }
          return new AIMessageChunk({
            content: '',
            tool_calls: [
              {
                id: `check-${modelTurns.length}`,
                name: VALIDATE_MARKDOWN_ARTIFACT,
                args,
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
        ...(mode === 'word confirmation' ? [expect.stringContaining('revision=3')] : []),
        expect.stringContaining(mode === 'complete draft' ? 'structure is valid' : corrected),
      ]);
    },
  );
});
