/**
 * @jest-environment jsdom
 */
import { EModelEndpoint } from 'librechat-data-provider';
import { fireEvent, render, screen } from '@testing-library/react';
import type { TConversation, TMessage } from 'librechat-data-provider';
import type { ComponentProps } from 'react';
import type { MessageAudioProps, MessagesHost } from '../../../react/messages/host';
import type { ChatContract } from '../../../react/chat/contract';
import { createMessagesHost } from '../../../__fixtures__/messagesHost';
import { MessagesHostProvider } from '../../../react/messages/host';
import { ChatContext } from '../../../react/chat/context';
import { initEnglish } from '../../../__fixtures__/i18n';
import HoverButtons from '../HoverButtons';

beforeAll(async () => {
  await initEnglish();
});

const conversation = {
  conversationId: 'convo-1',
  endpoint: EModelEndpoint.agents,
} as TConversation;

const question = {
  messageId: 'user-1',
  conversationId: 'convo-1',
  parentMessageId: null,
  isCreatedByUser: true,
  text: 'What is 2 + 2?',
} as TMessage;

const answer = {
  messageId: 'assistant-1',
  conversationId: 'convo-1',
  parentMessageId: 'user-1',
  isCreatedByUser: false,
  text: 'The answer is 4.',
} as TMessage;

function renderButtons(
  overrides: Partial<MessagesHost> = {},
  isSubmitting = false,
  props: Partial<ComponentProps<typeof HoverButtons>> = {},
) {
  const ask: ChatContract['ask'] = jest.fn();
  const chat = { index: 0, isSubmitting, ask } as ChatContract;
  render(
    <ChatContext.Provider value={chat}>
      <MessagesHostProvider host={createMessagesHost(overrides)}>
        <HoverButtons
          index={0}
          isLast={true}
          isEditing={false}
          message={answer}
          conversation={conversation}
          enterEdit={jest.fn()}
          regenerate={jest.fn()}
          handleContinue={jest.fn()}
          copyToClipboard={jest.fn()}
          getCanCopy={() => true}
          latestMessageId={answer.messageId}
          {...props}
        />
      </MessagesHostProvider>
    </ChatContext.Provider>,
  );
  return ask;
}

describe('HoverButtons', () => {
  it('draws no read-aloud control when the host renders none', () => {
    renderButtons();

    expect(screen.queryByTestId('read-aloud-button')).toBeNull();
    expect(screen.getByTestId('copy-response-button')).toHaveAccessibleName('Copy to clipboard');
  });

  it('hands the host the spoken text and draws its control as a toolbar button', () => {
    const renderMessageAudio = jest.fn(({ renderButton }: MessageAudioProps) =>
      renderButton?.({ onClick: jest.fn(), title: 'Read aloud', icon: null }),
    );
    renderButtons({ renderMessageAudio });

    expect(renderMessageAudio).toHaveBeenCalledWith(
      expect.objectContaining({ index: 0, messageId: answer.messageId, content: answer.text }),
    );
    expect(screen.getByTestId('read-aloud-button')).toHaveAccessibleName('Read aloud');
  });

  it('offers rerun once the host thread shows the parent is the user turn', () => {
    renderButtons({ useGetMessages: () => () => [question, answer] });

    expect(screen.getByTestId('regenerate-generation-button')).toBeEnabled();
    expect(screen.getByTestId('regenerate-generation-button')).toHaveAccessibleName('Regenerate');
  });

  it('withholds rerun when the host thread holds no parent to replay', () => {
    renderButtons({ useGetMessages: () => () => [answer] });

    expect(screen.queryByTestId('regenerate-generation-button')).toBeNull();
  });

  it('withholds rerun while a queued follow-up is about to start', () => {
    renderButtons({
      useGetMessages: () => () => [question, answer],
      useHasPendingTurn: (conversationId) => conversationId === conversation.conversationId,
    });

    expect(screen.queryByTestId('regenerate-generation-button')).toBeNull();
  });

  it('withholds rerun while the pane is generating', () => {
    renderButtons({ useGetMessages: () => () => [question, answer] }, true);

    expect(screen.queryByTestId('regenerate-generation-button')).toBeNull();
  });
});

describe('Markdown review', () => {
  const message = {
    ...answer,
    metadata: { markdownQuality: { issues: [{ code: 'heading-jump', line: 2 }] } },
  };
  const button = () => screen.queryByRole('button', { name: 'Improve Markdown' });

  it('sends a localized follow-up without forwarding findings or staged composer data', () => {
    const ask = renderButtons({}, false, { message });
    fireEvent.click(screen.getByRole('button', { name: 'Improve Markdown' }));

    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith(
      {
        text: 'Improve the Markdown formatting of your last answer. Preserve its language, meaning, code and URLs. Return only the revised answer.',
        parentMessageId: message.messageId,
      },
      { overrideFiles: [], overrideManualSkills: [], overrideQuotes: [], overrideReasoning: null },
    );
  });

  it('does not send after the active branch changed', () => {
    const ask = renderButtons({}, false, { message, getLatestMessageId: () => 'new-tail' });
    fireEvent.click(screen.getByRole('button', { name: 'Improve Markdown' }));
    expect(ask).not.toHaveBeenCalled();
  });

  it.each([
    { metadata: undefined },
    { metadata: { markdownQuality: { issues: [] } } },
    { metadata: { markdownQuality: { issues: 'malformed' } } },
    { isCreatedByUser: true },
    { searchResult: true },
    { error: true },
    { unfinished: true },
    { finish_reason: 'length' },
  ])('hides the action on an ineligible message %j', (overrides) => {
    renderButtons({}, false, { message: { ...message, ...overrides } });
    expect(button()).toBeNull();
  });

  it.each([
    { isLast: false },
    { latestMessageId: 'other' },
    { isEditing: true },
    {
      conversation: {
        ...conversation,
        subagentThread: {
          parentConversationId: 'root',
          rootConversationId: 'root',
          parentMessageId: 'm1',
          parentToolCallId: 'tool1',
          subagentType: 'helper',
          subagentKind: 'agent' as const,
          depth: 1,
        },
      },
    },
  ])('hides the action on inactive or read-only rows %j', (props) => {
    renderButtons({}, false, { message, ...props });
    expect(button()).toBeNull();
  });

  it.each([true, false])('hides the action on busy panes (submitting %s)', (submitting) => {
    renderButtons({ useHasPendingTurn: () => !submitting }, submitting, { message });
    expect(button()).toBeNull();
  });
});
