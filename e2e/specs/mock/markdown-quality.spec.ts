import { test, expect } from '@playwright/test';
import {
  MOCK_REPLY_TEXT,
  MOCK_ENDPOINTS,
  enableArtifacts,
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

test('streams a corrected word and keeps code and links intact after reopening', async ({
  page,
}) => {
  await page.goto(NEW_CHAT_PATH);
  await selectMockEndpoint(page, MOCK_ENDPOINTS[0]);
  await enableArtifacts(page);
  await sendMessageAndWaitForCompletion(page, 'E2E_MIXED_SCRIPT_DRAFT');
  const messages = messagesView(page);
  const checkReply = async () => {
    await expect(messages.getByText('Курица в духовке.', { exact: false })).toBeVisible();
    await expect(messages.getByRole('link', { name: 'Рецепт' })).toHaveAttribute('href', '/recipe');
    await expect(messages.locator('code').filter({ hasText: /^Куpица$/ })).toBeVisible();
  };
  await checkReply();
  await page.reload();
  await checkReply();
});
