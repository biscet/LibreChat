import { Providers, initializeModel, createMetadataAggregator } from '@librechat/agents';
import type { MarkdownQuality } from 'librechat-data-provider';
import type { OpenAIClientOptions } from '@librechat/agents';

export type RecordUsage = (
  collected: ReturnType<typeof createMetadataAggregator>['collected'],
  model: string,
  estimate: () => { promptText: string; completionText: string },
) => Promise<void>;

/** Use the foreground transport, including its endpoint guards. No tools, history, retries or fallback. */
export async function requestMarkers(
  client: OpenAIClientOptions,
  settings: MarkdownQuality,
  prompt: string,
  signal: AbortSignal,
  recordUsage: RecordUsage,
): Promise<string | undefined> {
  const name = client.model;
  if (!name || !client.configuration?.baseURL || !client.apiKey || signal.aborted) return;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(settings.repairTimeoutMs)]);
  const model = initializeModel({
    provider: Providers.OPENAI,
    disableToolCalling: true,
    clientOptions: {
      model: name,
      apiKey: client.apiKey,
      configuration: { ...client.configuration, maxRetries: 0 },
      maxRetries: 0,
      maxTokens: settings.repairMaxTokens,
      streaming: false,
      temperature: 0,
    },
  });
  const { handleLLMEnd, collected } = createMetadataAggregator();
  const response = await model.invoke(prompt, { signal: deadline, callbacks: [{ handleLLMEnd }] });
  const reply = typeof response?.content === 'string' ? response.content : '';
  await recordUsage(collected, name, () => ({ promptText: prompt, completionText: reply }));
  if (!deadline.aborted) return reply;
}
