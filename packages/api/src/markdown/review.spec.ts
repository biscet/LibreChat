import { AIMessage } from '@librechat/agents/langchain/messages';
import { ContentTypes, markdownQualitySchema } from 'librechat-data-provider';
import { bindMarkdownMonitor, finishMarkdownReview, monitorMarkdown } from './runtime';
import { createMarkdownArtifactTool } from '~/artifacts/markdown';
import { reviewArtifact, reviewMarkdown } from './review';
import { planRepair } from './repair';
import { finding } from './rules';

const settings = markdownQualitySchema.parse({ mode: 'repair' });
const opening = ':::artifact{title="Личный план" identifier="draft" type="text/markdown"}';
const wrap = (body: string) => [opening, '````markdown', body, '````', ':::'].join('\n');

describe('Repair with a one-issue feedback budget', () => {
  async function repair(text: string, profile: 'docs' | 'article' = 'docs') {
    const monitor = monitorMarkdown({
      settings: { ...settings, maxIssues: 1 },
      profile,
      allowRepair: true,
      instructions: '',
      hint: '',
    });
    const run = {};
    const signal = new AbortController().signal;
    bindMarkdownMonitor(run, monitor);
    await monitor.hook(
      {
        hook_event_name: 'Stop',
        runId: 'review',
        messages: [new AIMessage(text)],
        stopHookActive: false,
        continuationCount: 0,
        continuationBudgetRemaining: 1,
      },
      signal,
    );
    const part = { type: ContentTypes.TEXT as const, text };
    const metadata = await finishMarkdownReview(run, [part], signal, jest.fn());
    return { text: part.text, ...metadata?.markdownQuality };
  }

  it.each([false, true])(
    'accepts a fix that reveals a previous warning (artifact=%s)',
    async (artifact) => {
      const draft = '# Plan\n### Setup\n\n![](logo.png) [here](/docs)';
      const source = artifact ? wrap(draft) : draft;
      expect(await repair(source)).toMatchObject({
        text: source.replace('###', '##'),
        repaired: true,
        issues: [{ code: 'image-alt', line: artifact ? 6 : 4 }],
      });
    },
  );

  it('limits the plan as well as metadata even when several errors are fixable', async () => {
    expect(await repair('# Plan\n### Setup\n\n##Usage\n\n![](logo.png)')).toMatchObject({
      text: '# Plan\n## Setup\n\n##Usage\n\n![](logo.png)',
      repaired: true,
      issues: [{ code: 'heading-space', line: 4 }],
    });
  });

  it('rejects a new article-intro warning hidden behind the existing article-title warning', async () => {
    const draft = '# Title\n\n##Details';
    expect(await repair(draft, 'article')).toMatchObject({
      text: draft,
      repaired: false,
      issues: [{ code: 'heading-space', line: 3 }],
    });
  });
});

describe('Review and repair of Markdown documents in chat', () => {
  it('maps findings to the response and edits only the chosen marker inside a CRLF draft', () => {
    const body = [
      '## Руководство',
      '',
      '  #### [Запуск](https://private.example)  ',
      '',
      '```md',
      '#### Пример',
      '![]()',
      '```',
    ].join('\n');
    const text = ['Перед началом 👋', '', '  ' + wrap(body), '', 'Конец.  ', '']
      .join('\n')
      .replaceAll('\n', '\r\n');
    const findings = reviewMarkdown(text, 'chat', settings);
    expect(findings).toMatchObject([{ code: 'heading-jump', line: 7, severity: 'error' }]);
    const plan = planRepair(text, findings);
    expect(plan?.prompt).toContain('L3 heading-jump H4');
    expect(plan?.prompt).not.toMatch(/Руководство|private|запуск|план|draft/i);
    expect(plan?.apply('[6]')).toBeUndefined();
    const fixed = plan?.apply('[3]');
    expect(fixed).toBe(text.replace('#### [Запуск]', '### [Запуск]'));
    expect(reviewMarkdown(fixed ?? '', 'chat', settings)).toEqual([]);
  });

  it('keeps the reply and other artifacts while fixing the last body line locally', () => {
    const body = '# Title\n\n# Another';
    const prefix = wrap(body).replace('text/markdown', 'text/html');
    const markdown = wrap(body).replace('text/markdown', 'md');
    const text = [prefix, 'Next document.', markdown].join('\n\n');
    const issues = reviewMarkdown(text, 'chat', settings);
    expect(issues).toMatchObject([{ code: 'duplicate-h1', line: 15 }]);
    const plan = planRepair(text, issues);
    expect(plan?.definite).toBe('[2]');
    expect(plan?.apply('[2]')).toBe(
      [prefix, 'Next document.', markdown.replace('# Another', '## Another')].join('\n\n'),
    );
  });

  it('keeps literal directive examples and non-Markdown documents opaque', () => {
    const draft = wrap('# A\n### Jump\n\n[here]()');
    const text = [
      '~~~~~md',
      draft,
      '~~~~~',
      '',
      draft.replace('text/markdown', 'image/svg+xml'),
    ].join('\n');
    expect(reviewMarkdown(text, 'chat', settings)).toEqual([]);
    expect(planRepair(text, [finding('heading-jump', 5)])).toBeUndefined();
  });

  it('preserves the article profile only inside the document', () => {
    const text = ['Here is the draft.', '', wrap('Body with no title.')].join('\n');
    expect(reviewMarkdown(text, 'article', settings)).toMatchObject([
      { code: 'missing-h1', line: 5, severity: 'warning' },
    ]);
    expect(reviewMarkdown(text, 'chat', settings)).toEqual([]);
  });

  it('reports the line of a broken wrapper without rewriting it', () => {
    const text = ['Before', '', opening, '# Title', '### Jump', ':::'].join('\n');
    const issues = reviewMarkdown(text, 'chat', settings);
    expect(issues).toMatchObject([{ code: 'artifact-wrapper', line: 4, severity: 'error' }]);
    expect(planRepair(text, issues)).toBeUndefined();
  });

  it('prioritizes errors across chat and document within one shared budget', () => {
    const text = ['[here](/url)', '', wrap('# Title\n\n### Heading'), '', '[](/url)'].join('\n');
    expect(reviewMarkdown(text, 'chat', { ...settings, maxIssues: 2 })).toMatchObject([
      { code: 'heading-jump', line: 7 },
      { code: 'empty-link', line: 11 },
    ]);
    expect(reviewMarkdown(text + 'x'.repeat(256), 'chat', { ...settings, maxChars: 256 })).toEqual(
      [],
    );
  });
});

describe('Optional Markdown artifact feedback', () => {
  const draft = wrap('# Private\n\n### Details\n\n[here](/secret)');

  it('counts leading blank lines in both wrapper and document feedback', () => {
    expect(reviewArtifact('\r\n \r\n' + draft, 'docs', 1)[0].line).toBe(7);
    expect(reviewArtifact('\n\nwrong header', 'docs', 1)[0].line).toBe(3);
  });

  it('allows repeated draft checks when the feature is not configured', async () => {
    const tool = createMarkdownArtifactTool();
    await expect(tool.invoke({ draft: opening })).resolves.toContain('run this check again');
    await expect(tool.invoke({ draft })).resolves.toContain('structure is valid');
  });

  it('reviews one draft per tool with bounded advice and no echoed content', async () => {
    const tool = createMarkdownArtifactTool({ ...settings, maxIssues: 1 });
    const feedback = await tool.invoke({ draft });
    expect(feedback).toContain('Line 5:');
    expect(feedback).toContain('without another check');
    expect(feedback).not.toMatch(/Line 7|secret|Private|Details|Личный план/);
    await expect(tool.invoke({ draft })).resolves.toContain('Skip further checks');
    await expect(createMarkdownArtifactTool(settings).invoke({ draft })).resolves.toContain(
      'Line 7:',
    );
  });

  it('combines word and structure advice in one bounded check without quoting the draft', async () => {
    const draft = '\r\n' + wrap('# Sample\n\n### Setup\n\nКисinka в соусе.');
    const tool = createMarkdownArtifactTool(settings);
    const feedback = await tool.invoke({ draft });
    expect(feedback).toContain('Line 6: Use the next heading level');
    expect(feedback).toContain('Line 8: Check for mixed scripts');
    expect(feedback).not.toMatch(/Кисinka|соусе|revision|replacements/);
    await expect(tool.invoke({ draft })).resolves.toContain('Skip further checks');
    await expect(
      createMarkdownArtifactTool({ ...settings, maxIssues: 1 }).invoke({ draft }),
    ).resolves.not.toContain('mixed scripts');
  });

  it('keeps script checks out of code, link destinations and saved Markdown advice', async () => {
    const draft = wrap('# Температура\n\n`Cuрица` [Recipe](/Кисinka)');
    await expect(createMarkdownArtifactTool(settings).invoke({ draft })).resolves.toContain(
      'structure is valid',
    );
    expect(reviewMarkdown(wrap('# Cuрица'), 'artifact', settings)).toEqual([]);
  });

  it('skips oversized drafts and accepts a valid document with advice enabled', async () => {
    const tool = createMarkdownArtifactTool({ ...settings, maxChars: 256 });
    await expect(tool.invoke({ draft: wrap('# Title\n' + 'x'.repeat(256)) })).resolves.toContain(
      'Skip further checks',
    );
    await expect(
      createMarkdownArtifactTool(settings).invoke({ draft: wrap('# Title') }),
    ).resolves.toContain('structure is valid');
  });

  it('uses the requested document profile for standalone draft feedback', () => {
    const text = wrap('~~~\nconst x = 1;\n~~~');
    expect(reviewArtifact(text, 'docs', 1)).toMatchObject([{ code: 'code-language', line: 3 }]);
    expect(reviewArtifact(text, 'artifact', 1)).toEqual([]);
  });
});
