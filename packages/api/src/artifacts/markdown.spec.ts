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

  it('feeds validation back to the model before collecting its final answer', async () => {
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
        if (feedback.includes('structure is valid')) return new AIMessageChunk(validDraft);
        return new AIMessageChunk({
          content: '',
          tool_calls: [
            {
              id: `check-${modelTurns.length}`,
              name: VALIDATE_MARKDOWN_ARTIFACT,
              args: { draft: feedback ? validDraft : unfenced },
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
      expect.stringContaining('structure is valid'),
    ]);
  });
});
