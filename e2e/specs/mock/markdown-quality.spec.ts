import { test, expect } from '@playwright/test';
import {
  MOCK_REPLY_TEXT,
  NEW_CHAT_PATH,
  messagesView,
  selectMockEndpoint,
  sendMessageAndWaitForCompletion,
} from './helpers';

const endpoint = { label: 'Mock Markdown', model: 'mock-markdown' };

test('repairs only the heading in the final message and keeps it across reload', async ({
  page,
}) => {
  await page.goto(NEW_CHAT_PATH);
  await selectMockEndpoint(page, endpoint);
  await sendMessageAndWaitForCompletion(page, 'E2E_MARKDOWN_REPAIR');
  const messages = messagesView(page);
  const heading = messages.getByRole('heading', { name: 'Setup', level: 2 });
  await expect(heading).toBeVisible();
  await page.reload();
  await expect(heading).toBeVisible();
  await expect(messages.locator('code').filter({ hasText: '### literal' })).toBeVisible();
  await expect(messages.getByRole('button', { name: 'Improve Markdown' })).toHaveCount(0);
});

test('Markdown feedback survives reload and revises the last answer without consuming the draft', async ({
  page,
}) => {
  await page.goto(NEW_CHAT_PATH);
  await selectMockEndpoint(page, endpoint);
  await sendMessageAndWaitForCompletion(page, 'E2E_REPLY:[here](/doc)');
  const messages = messagesView(page);
  const review = messages.getByRole('button', { name: 'Improve Markdown' });
  await expect(review).toBeVisible();
  await page.reload();
  await expect(review).toBeVisible();
  const input = page.getByRole('textbox', { name: 'Message input' });
  await input.fill('My next question');
  await review.click();
  await expect(
    messages.getByText('Improve the Markdown formatting', { exact: false }),
  ).toBeVisible();
  await expect(messages.getByText(MOCK_REPLY_TEXT, { exact: false })).toBeVisible();
  await expect(review).toHaveCount(0);
  await expect(input).toHaveValue('My next question');
  await page.reload();
  await expect(input).toHaveValue('My next question');
});
