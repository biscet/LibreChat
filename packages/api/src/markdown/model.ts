import { Providers, initializeModel, createMetadataAggregator } from '@librechat/agents';
import type { MarkdownQuality } from 'librechat-data-provider';
import type { OpenAIClientOptions } from '@librechat/agents';

export type RecordUsage = (
  collected: ReturnType<typeof createMetadataAggregator>['collected'],
  model: string,
  estimate: () => { promptText: string; completionText: string },
) => Promise<void>;

/** Some local servers default to thinking. Keep explicit opt-outs without copying tool or routing options. */
function markerOptions(client: OpenAIClientOptions): Record<string, unknown> {
  const options = client.modelKwargs;
  const template = options?.chat_template_kwargs;
  if (template?.enable_thinking === false)
    return { chat_template_kwargs: { enable_thinking: false } };
  // Chat Completions serializes the client's top-level reasoning.effort as a scalar.
  const effort = options?.reasoning_effort ?? client.reasoning?.effort;
  if (effort === 'none' || effort === 'off') return { reasoning_effort: effort };
  const reasoning = options?.reasoning;
  if (reasoning?.enabled === false) return { reasoning: { enabled: false } };
  if (reasoning?.effort === 'none') return { reasoning: { effort: 'none' } };
  return {};
}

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
      modelKwargs: markerOptions(client),
      maxRetries: 0,
      maxTokens: settings.repairMaxTokens,
      streaming: false,
      temperature: 0,
    },
  });
  const { handleLLMEnd, collected } = createMetadataAggregator();
  const response = await model.invoke(prompt, { signal: deadline, callbacks: [{ handleLLMEnd }] });
  const reply = typeof response?.content === 'string' ? response.content : '';
  const timely = !deadline.aborted;
  await recordUsage(collected, name, () => ({ promptText: prompt, completionText: reply }));
  if (timely && !signal.aborted) return reply;
}
