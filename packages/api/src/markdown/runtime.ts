import { logger } from '@librechat/data-schemas';
import { ContentTypes } from 'librechat-data-provider';
import type { HookCallback, OpenAIClientOptions } from '@librechat/agents';
import type { TMessageContentParts } from 'librechat-data-provider';
import type { MarkdownTurn } from './policy';
import type { RecordUsage } from './model';
import type { Finding } from './validate';
import { messageRole, messageText } from './policy';
import { reviewMarkdown } from './review';
import { requestMarkers } from './model';
import { planRepair } from './repair';

type Review = {
  source: string;
  issues: Finding[];
  turn: MarkdownTurn;
  client?: OpenAIClientOptions;
};

type Monitor = {
  hook: HookCallback<'Stop'>;
  latest?: Review;
};

const monitors = new WeakMap<object, Monitor>();

/** Observe completed model output only. Blocking Stop would append a second answer to the stream. */
export function monitorMarkdown(turn: MarkdownTurn, client?: OpenAIClientOptions): Monitor {
  const { settings, profile } = turn;
  const monitor: Monitor = {
    hook(input, signal) {
      monitor.latest = undefined;
      const last = input.messages[input.messages.length - 1];
      if (
        signal.aborted ||
        input.stopReason ||
        !last ||
        input.executionContext ||
        !['ai', 'assistant'].includes(messageRole(last) ?? '') ||
        (last.response_metadata &&
          'finish_reason' in last.response_metadata &&
          last.response_metadata.finish_reason === 'length') ||
        ('tool_calls' in last && Array.isArray(last.tool_calls) && last.tool_calls.length)
      )
        return {};
      const source = messageText(last);
      const current = input.stopHookActive ? { ...turn, allowRepair: false } : turn;
      let issues: Finding[];
      try {
        issues = reviewMarkdown(
          source,
          profile,
          settings,
          current.allowRepair ? 'comparison' : 'feedback',
        );
      } catch {
        logger.debug('[markdown] Skipping unparseable response');
        return {};
      }
      if (issues.length) {
        logger.debug('[markdown] Completed review', {
          profile,
          codes: issues.slice(0, settings.maxIssues).map((issue) => issue.code),
        });
        monitor.latest = {
          source,
          issues,
          turn: current,
          client,
        };
      }
      return {};
    },
  };
  return monitor;
}

export function bindMarkdownMonitor(run: object, monitor: Monitor): void {
  monitors.set(run, monitor);
}

type MarkdownMetadata = {
  markdownQuality: {
    profile: MarkdownTurn['profile'];
    repaired: boolean;
    issues: Omit<Finding, 'message'>[];
  };
};

function summary(review: Review, issues: Finding[], repaired: boolean): MarkdownMetadata {
  return {
    markdownQuality: {
      profile: review.turn.profile,
      repaired,
      issues: issues
        .slice(0, review.turn.settings.maxIssues)
        .map(({ code, line, severity }) => ({ code, line, severity })),
    },
  };
}

/** Called once after streaming and before native chat persistence. No second SSE message. */
export async function finishMarkdownReview(
  run: object,
  parts: TMessageContentParts[],
  signal: AbortSignal,
  recordUsage: RecordUsage,
): Promise<MarkdownMetadata | undefined> {
  const review = monitors.get(run)?.latest;
  monitors.delete(run);
  if (!review || signal.aborted) return;
  const { source, turn, issues, client } = review;
  const { profile, settings } = turn;
  let index = parts.length - 1;
  while (index >= 0 && parts[index]?.type !== ContentTypes.TEXT) index--;
  const part = parts[index];
  if (part?.type !== ContentTypes.TEXT || part.phase === 'commentary' || part.text !== source)
    return;
  const original = summary(review, issues, false);
  if (!turn.allowRepair) return original;

  try {
    const plan = planRepair(source, issues.slice(0, settings.maxIssues));
    if (!plan) return original;
    let reply = plan.definite;
    if (!reply && client) {
      reply = await requestMarkers(client, settings, plan.prompt, signal, recordUsage);
    }
    const candidate = reply && plan.apply(reply);
    if (
      !candidate ||
      candidate.length > settings.maxChars ||
      signal.aborted ||
      part.text !== source
    )
      return original;
    const remaining = reviewMarkdown(candidate, profile, settings, 'comparison');
    const fewerErrors =
      remaining.filter((issue) => issue.severity === 'error').length <
      issues.filter((issue) => issue.severity === 'error').length;
    if (!fewerErrors) return original;
    const previousCodes = new Set(issues.map((issue) => issue.code));
    if (remaining.some((issue) => !previousCodes.has(issue.code))) return original;
    part.text = candidate;
    return summary(review, remaining, true);
  } catch {
    logger.debug('[markdown] Optional repair unavailable');
    return original;
  }
}
