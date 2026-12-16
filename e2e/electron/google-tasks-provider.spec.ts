import { expect, Page, test, TestInfo } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createFakeGoogleTasks,
  installFakeGoogleTasks,
  seedOAuthToken,
} from '../utils/google-tasks-fake';
import { createElectronSession, skipOnboardingAndReload } from './electron-app';

const shot = async (page: Page, testInfo: TestInfo, name: string): Promise<void> => {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
};

/** Turns on the issues panel and adds Google Tasks with both lists, as a user would. */
const setUpGoogleTasks = async (page: Page, testInfo: TestInfo): Promise<void> => {
  // A new install hides the issues panel; turn it on like a user would.
  await page.evaluate(() => (location.hash = '/config'));
  const issuesPanel = page.getByRole('switch', { name: /Issues panel/ });
  await issuesPanel.scrollIntoViewIfNeeded();
  await issuesPanel.click();
  await expect(issuesPanel).toBeChecked();
  await page.evaluate(() => (location.hash = '/tag/TODAY/tasks'));

  // Set up the provider like a user: issue panel → "+" tab → Google Tasks.
  await page.locator('.e2e-toggle-issue-provider-panel').click();
  await page.locator('issue-panel .mat-mdc-tab').last().click();
  await page.getByRole('button', { name: 'Google Tasks', exact: true }).click();
  const dialog = page.locator('dialog-edit-issue-provider');
  await dialog.locator('mat-select[id*="taskListIds"]').click();
  await page.getByRole('option', { name: 'My Tasks', exact: true }).click();
  await page.getByRole('option', { name: 'Work', exact: true }).click();
  await expect(page.getByRole('option', { name: 'Work', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.keyboard.press('Escape');
  await expect(dialog.locator('mat-select[id*="taskListIds"]')).toContainText(
    'My Tasks, Work',
  );
  await shot(page, testInfo, '01-setup');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toBeHidden();
};

test('Google Tasks: import open tasks, keep the mail link, sync done both ways', async ({}, testInfo) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'sp-electron-google-tasks-'));
  const electron = createElectronSession(directory);
  const fake = createFakeGoogleTasks();

  try {
    const page = await electron.launch();
    await installFakeGoogleTasks(page, fake);
    await skipOnboardingAndReload(page, () => seedOAuthToken(page));

    await setUpGoogleTasks(page, testInfo);

    // Open tasks of both lists are offered for import.
    await page.locator('issue-panel .mat-mdc-tab').first().click();
    await page.locator('issue-provider-tab input[name="search"]').fill('the');
    const offer = page.locator('issue-preview-item', { hasText: 'Reply to the offer' });
    await expect(offer).toBeVisible();
    await expect(
      page.locator('issue-preview-item', { hasText: 'Write the weekly report' }),
    ).toBeVisible();
    await shot(page, testInfo, '02-open-google-tasks');

    // Import the task created from Gmail; its subtask comes along.
    await offer.getByRole('button').first().click();
    await page.locator('.e2e-toggle-issue-provider-panel').click();
    const task = page.locator('task', { hasText: 'Reply to the offer' }).first();
    await expect(task).toBeVisible();
    await expect(task.locator('task', { hasText: 'Check the numbers' })).toBeVisible();

    // The task details link back to the mail.
    // The parent row also contains its subtask's buttons: take the parent's own.
    await expect(async () => {
      await task.hover();
      await task.locator('.show-additional-info-btn').first().click({ timeout: 2000 });
    }).toPass({ timeout: 15000 });
    // Notes and due day came along on import.
    await expect(page.locator('task-detail-panel')).toContainText('Created from Gmail');
    await page.locator('task-detail-panel').getByText('Google Tasks').first().click();
    await expect(page.getByRole('link', { name: 'Offer 2027' })).toHaveAttribute(
      'href',
      'https://mail.google.com/mail/#all/abc',
    );
    await shot(page, testInfo, '03-task-with-mail-link');
    await page.keyboard.press('Escape');

    // Done in Super Productivity → completed in Google Tasks.
    await expect(async () => {
      await task.hover();
      await task.locator('done-toggle').first().click({ timeout: 2000 });
    }).toPass({ timeout: 15000 });
    await expect
      .poll(() => fake.patches.find((p) => p.taskId === 't1')?.body.status)
      .toBe('completed');
    await shot(page, testInfo, '04-done-synced');

    // Reopened in Google Tasks → open again in Super Productivity after a refresh.
    const remote = fake.tasks.get('L1')!.find((t) => t.id === 't1')!;
    remote.status = 'needsAction';
    remote.completed = null;
    remote.updated = new Date(Date.now() + 60_000).toISOString();
    // Right-click the parent's own title: the row's center is its subtask.
    await page
      .locator('task-title', { hasText: 'Reply to the offer' })
      .filter({ visible: true })
      .first()
      .click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Update issue data' }).click();
    await expect(
      page.locator('task:not(.isDone)', { hasText: 'Reply to the offer' }).first(),
    ).toBeVisible();
    // Let the move out of "Completed" finish so the screenshot shows the result.
    await page.waitForTimeout(600);
    await shot(page, testInfo, '05-reopened-from-google');
  } finally {
    await electron.dispose();
  }
});

test('Google Tasks: a task scheduled at a time keeps its due day in Google', async ({}, testInfo) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'sp-electron-google-tasks-'));
  const electron = createElectronSession(directory);
  const fake = createFakeGoogleTasks();

  try {
    const page = await electron.launch();
    await installFakeGoogleTasks(page, fake);
    await skipOnboardingAndReload(page, () => seedOAuthToken(page));
    await setUpGoogleTasks(page, testInfo);

    await page.locator('issue-panel .mat-mdc-tab').first().click();
    await page.locator('issue-provider-tab input[name="search"]').fill('weekly');
    await page
      .locator('issue-preview-item', { hasText: 'Write the weekly report' })
      .getByRole('button')
      .first()
      .click();
    await page.locator('.e2e-toggle-issue-provider-panel').click();
    const row = page.locator('task', { hasText: 'Write the weekly report' }).first();
    await expect(row).toBeVisible();

    // Google Tasks keeps only a day: a time set in Super Productivity must
    // still move the Google task to that day, never clear its due date.
    const taskId = await row.getAttribute('data-task-id');
    await row.locator('task-title').click();
    const textarea = page.locator(`task[data-task-id="${taskId}"] textarea`).first();
    await expect(textarea).toBeVisible();
    await textarea.fill('Write the weekly report @tomorrow 15:00');
    await page.keyboard.press('Tab');

    const tomorrow = await page.evaluate(() => {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      return d.toLocaleDateString('en-CA');
    });
    await expect
      .poll(() => fake.patches.filter((p) => p.taskId === 't3').map((p) => p.body.due))
      .toContain(`${tomorrow}T00:00:00.000Z`);
    expect(
      fake.patches.filter((p) => p.taskId === 't3').some((p) => p.body.due === null),
    ).toBe(false);
  } finally {
    await electron.dispose();
  }
});

test('Google Tasks: a Google Keep reminder comes with its day and a link to the note', async ({}, testInfo) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'sp-electron-google-tasks-keep-'));
  const electron = createElectronSession(directory);
  const fake = createFakeGoogleTasks();

  try {
    const page = await electron.launch();
    await installFakeGoogleTasks(page, fake);
    await skipOnboardingAndReload(page, () => seedOAuthToken(page));
    await setUpGoogleTasks(page, testInfo);

    await page.locator('issue-panel .mat-mdc-tab').first().click();
    await page.locator('issue-provider-tab input[name="search"]').fill('Dentist');
    const reminder = page.locator('issue-preview-item', { hasText: 'Dentist' });
    await expect(reminder).toBeVisible();
    await reminder.getByRole('button').first().click();
    await page.locator('.e2e-toggle-issue-provider-panel').click();

    // Due today in Google, so it lands in Today.
    const task = page
      .locator('task', { hasText: 'Dentist – call before Friday' })
      .first();
    await expect(task).toBeVisible();
    await expect(async () => {
      await task.hover();
      await task.locator('.show-additional-info-btn').first().click({ timeout: 2000 });
    }).toPass({ timeout: 15000 });
    await page.locator('task-detail-panel').getByText('Google Tasks').first().click();
    const keepLink = page.getByRole('link', { name: 'Open in Keep' });
    await expect(keepLink).toHaveAttribute(
      'href',
      'https://keep.google.com/u/0/#NOTE/n1',
    );
    await keepLink.scrollIntoViewIfNeeded();
    await shot(page, testInfo, '09-keep-reminder-link');
  } finally {
    await electron.dispose();
  }
});
