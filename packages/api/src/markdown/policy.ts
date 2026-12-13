import { isIP } from 'node:net';
import type { BaseMessage } from '@librechat/agents/langchain/messages';
import type { MarkdownQuality } from 'librechat-data-provider';
import type { Profile } from './validate';
import {
  detectProfile,
  MARKDOWN_INSTRUCTIONS,
  PROFILE_HINTS,
  requestsRawJson,
  skipsMarkdown,
} from './profile';
import { describeFindings, reviewMarkdown } from './review';

function localURL(baseURL?: string): boolean {
  if (!baseURL || !URL.canParse(baseURL)) return false;
  const url = new URL(baseURL);
  if (!['http:', 'https:'].includes(url.protocol)) return false;
  const host = url.hostname.replace(/^\[|\]$|\.$/g, '');
  if (isIP(host) === 6) return host === '::1' || /^f[cd][0-9a-f]{2}:/i.test(host);
  if (isIP(host) === 4) return /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host);
  return (
    host === 'host.docker.internal' ||
    host.endsWith('.local') ||
    host.endsWith('.localhost') ||
    !host.includes('.')
  );
}

export function messageText(message?: BaseMessage): string {
  if (typeof message?.content === 'string') return message.content;
  if (!Array.isArray(message?.content)) return '';
  return message.content
    .flatMap((part) => (part.type === 'text' && typeof part.text === 'string' ? [part.text] : []))
    .join('\n');
}

export function messageRole(message: BaseMessage): string | undefined {
  return (
    message.getType?.() ??
    message._getType?.() ??
    ('role' in message && typeof message.role === 'string' ? message.role : undefined)
  );
}

// Skills, steering and retained answers may masquerade as a user message.
function synthetic(message: BaseMessage): boolean {
  const meta = message.additional_kwargs;
  return (
    meta?.isMeta === true ||
    meta?.injected === true ||
    meta?.source != null ||
    meta?.role === 'system' ||
    meta?.librechat_retained_answers != null
  );
}

function lastUser(messages: BaseMessage[], before: number): number {
  for (let i = before - 1; i >= 0; i--) {
    const role = messageRole(messages[i]);
    if ((role === 'human' || role === 'user') && !synthetic(messages[i])) return i;
  }
  return -1;
}

function explicitLayout(text: string): boolean {
  return /(?:\bh[1-6]\b|#{2,6}|\bheadings?\b|заголов[оак]|fences?|code blocks?|блок[аеу]? кода)/iu.test(
    text,
  );
}

/** A new pasted document must not inherit advice or a profile from the assistant's last turn. */
function revisesPreviousAnswer(request: string): boolean {
  const text = request.trim().split(/\r?\n/, 1)[0];
  const action =
    /^(?:please |пожалуйста,? )?(?:improve|fix|revise|correct|reformat|исправь|поправь|улучши|переформатируй|проверь) /iu.exec(
      text,
    );
  if (!action) return false;
  const target = text.slice(action[0].length);
  if (
    text === request.trim() &&
    /^(?:the )?(?:markdown(?: formatting)?|formatting|разметку|форматирование|маркдаун)[.!]?$/iu.test(
      target,
    )
  )
    return true;
  return (
    /(?:markdown|formatting|разметк|форматирован|маркдаун)/iu.test(target) &&
    /(?:your|previous|last) (?:answer|response|reply)|(?:предыдущ|последн|тво|сво)[а-яё]* ответ/iu.test(
      target,
    )
  );
}

type Input = {
  settings?: MarkdownQuality;
  endpoint: string;
  model?: string;
  baseURL?: string;
  instructions?: string | null;
  additional?: string | null;
  messages?: BaseMessage[];
  parameters?: object;
};

export type MarkdownTurn = {
  settings: MarkdownQuality;
  profile: Profile;
  instructions: string;
  hint: string;
  allowRepair: boolean;
  rawJson?: true;
};

function structured(parameters: object | undefined): boolean {
  if (!parameters) return false;
  const text = 'text' in parameters ? parameters.text : undefined;
  const formats = [
    'response_format' in parameters && parameters.response_format,
    text && typeof text === 'object' && 'format' in text && text.format,
  ];
  return formats.some(
    (format) =>
      !!format && !(typeof format === 'object' && 'type' in format && format.type === 'text'),
  );
}

export function markdownTurn({
  settings,
  endpoint,
  model,
  baseURL,
  instructions,
  additional,
  messages = [],
  parameters,
}: Input): MarkdownTurn | undefined {
  if (!settings?.enabled || structured(parameters)) return;
  const overrides = parameters && 'modelKwargs' in parameters ? parameters.modelKwargs : undefined;
  if (overrides && typeof overrides === 'object' && structured(overrides)) return;
  if (settings.models && (!model || !settings.models.includes(model))) return;
  const local = settings.endpoints
    ? settings.endpoints.some((name) => name.toLowerCase() === endpoint.toLowerCase())
    : localURL(baseURL);
  if (!local) return;

  const index = lastUser(messages, messages.length);
  if (index < 0) return;
  const request = messageText(messages[index]);
  let preserve = explicitLayout(instructions ?? '') || explicitLayout(additional ?? '');
  for (const message of messages) {
    const role = messageRole(message);
    if (role !== 'system' && role !== 'developer') continue;
    const text = messageText(message);
    if (skipsMarkdown(text)) return;
    preserve ||= explicitLayout(text);
  }
  if ((instructions && skipsMarkdown(instructions)) || (additional && skipsMarkdown(additional)))
    return;
  if (skipsMarkdown(request)) {
    if (preserve || !requestsRawJson(request)) return;
    const layout = request.replace(
      /(?:no|without) (?:code )?(?:fences?|blocks?)|без блок(?:а|ов) кода/giu,
      '',
    );
    if (explicitLayout(layout)) return;
    return {
      settings,
      profile: 'chat',
      rawJson: true,
      allowRepair: false,
      instructions: '',
      hint: 'Return raw JSON only, without code fences or commentary.',
    };
  }

  let profile = settings.profile === 'auto' ? detectProfile(request) : settings.profile;
  let feedback: string | undefined;
  let previousIndex = index - 1;
  while (previousIndex >= 0 && synthetic(messages[previousIndex])) previousIndex--;
  const previous = messages[previousIndex];
  // Recheck the selected branch only on an explicit revision. Never trust saved/client
  // metadata as instructions or repeat the answer in the model's context.
  if (
    settings.mode !== 'prompt' &&
    previous &&
    revisesPreviousAnswer(request) &&
    ['ai', 'assistant'].includes(messageRole(previous) ?? '')
  ) {
    if (settings.profile === 'auto' && profile === 'chat') {
      profile = detectProfile(messageText(messages[lastUser(messages, previousIndex)]));
    }
    try {
      const issues = reviewMarkdown(messageText(previous), profile, settings);
      if (issues.length)
        feedback =
          'Edit the previous answer only as listed. Keep all other wording, code and URLs unchanged. Add no examples or comments.\n' +
          describeFindings(issues);
    } catch {
      // Unparseable history must never prevent the requested revision.
      return;
    }
  }
  return {
    settings,
    profile,
    instructions: MARKDOWN_INSTRUCTIONS,
    hint: feedback ?? PROFILE_HINTS[profile],
    allowRepair: settings.mode === 'repair' && !feedback && !preserve && !explicitLayout(request),
  };
}
