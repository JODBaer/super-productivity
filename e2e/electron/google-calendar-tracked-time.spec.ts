import { expect, Page, Route, test, TestInfo } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  addTask,
  createElectronSession,
  exportBackup,
  skipOnboardingAndReload,
  startTracking,
} from './electron-app';

// Google Calendar has no E2E harness: a `page.route` fake answers the few
// Calendar API v3 calls involved and records the events the app writes.
const API = 'https://www.googleapis.com/calendar/v3';

interface WrittenEvent {
  calendarId: string;
  body: {
    id: string;
    summary: string;
    start: { dateTime: string };
    end: { dateTime: string };
  };
}

const installFakeGoogleCalendar = async (
  page: Page,
  written: WrittenEvent[],
): Promise<void> => {
  await page.route(`${API}/**`, async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname.endsWith('/users/me/calendarList')) {
      return route.fulfill({
        json: { items: [{ id: 'me@example.com', summary: 'Me', primary: true }] },
      });
    }
    const m = decodeURIComponent(url.pathname).match(/\/calendars\/([^/]+)\/events$/);
    if (m && req.method() === 'POST') {
      written.push({ calendarId: m[1], body: req.postDataJSON() });
      return route.fulfill({ json: req.postDataJSON() });
    }
    return route.fulfill({ json: { items: [] } });
  });
};

/** What a finished "Connect Google Account" leaves in the local token store. */
const seedOAuthToken = (page: Page, key: string): Promise<void> =>
  page.evaluate(
    (tokenKey) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('sup-plugin-oauth', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('tokens');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction('tokens', 'readwrite');
          tx.objectStore('tokens').put(
            JSON.stringify({
              accessToken: 'e2e-access-token',
              refreshToken: 'e2e-refresh-token',
              tokenUrl: 'https://oauth2.googleapis.com/token',
              clientId: 'e2e-client',
              expiresAt: Date.now() + 3_600_000,
            }),
            tokenKey,
          );
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    key,
  );

const shot = async (page: Page, testInfo: TestInfo, name: string): Promise<void> => {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
};

test('tracked time becomes a Google Calendar event with the real start and end', async ({}, testInfo) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'sp-electron-gcal-tracked-'));
  const electron = createElectronSession(directory);
  const written: WrittenEvent[] = [];

  try {
    const page = await electron.launch();
    await installFakeGoogleCalendar(page, written);
    await skipOnboardingAndReload(page);

    // A new install hides the issues panel; turn it on like a user would.
    await page.evaluate(() => (location.hash = '/config'));
    const issuesPanel = page.getByRole('switch', { name: /Issues panel/ });
    await issuesPanel.scrollIntoViewIfNeeded();
    await issuesPanel.click();
    await expect(issuesPanel).toBeChecked();
    await page.evaluate(() => (location.hash = '/tag/TODAY/tasks'));

    // Add Google Calendar and turn on "Add tracked time to Google Calendar".
    await page.locator('.e2e-toggle-issue-provider-panel').click();
    await page.locator('issue-panel .mat-mdc-tab').last().click();
    await page.getByRole('button', { name: 'Google Calendar', exact: true }).click();
    const dialog = page.locator('dialog-edit-issue-provider');
    await dialog.getByText('Add tracked time to Google Calendar').click();
    await expect(dialog.getByText('Calendar for tracked time')).toBeVisible();
    await shot(page, testInfo, '06-calendar-tracked-time-setting');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.locator('.e2e-toggle-issue-provider-panel').click();

    // Sign in the saved provider (the OAuth flow itself runs in the system
    // browser) and restart on a clock the test controls.
    const backup = await exportBackup(electron.app, page, directory);
    const providerId = (backup.data as unknown as { issueProvider: { ids: string[] } })
      .issueProvider.ids[0];
    await seedOAuthToken(page, `google-calendar-provider__oauth__${providerId}`);
    await page.evaluate(() => (location.hash = '/tag/TODAY/tasks'));
    await skipOnboardingAndReload(page, () => page.clock.install());

    // Track 25 minutes on a task, then stop.
    const id = await addTask(page, 'Write the weekly report');
    await startTracking(page, id);
    await page.clock.runFor(25 * 60 * 1000);
    await shot(page, testInfo, '07-tracking');
    const task = page.locator(`[data-task-id="${id}"]`);
    await task.hover();
    await task
      .locator('button', { has: page.locator('mat-icon', { hasText: /^pause$/ }) })
      .click();
    await page.clock.resume();

    await expect.poll(() => written.length, { timeout: 15_000 }).toBe(1);
    const event = written[0];
    expect(event.calendarId).toBe('primary');
    expect(event.body.summary).toBe('Write the weekly report');
    const durationMs =
      Date.parse(event.body.end.dateTime) - Date.parse(event.body.start.dateTime);
    expect(durationMs).toBeGreaterThanOrEqual(25 * 60 * 1000);
    expect(durationMs).toBeLessThan(26 * 60 * 1000);
    await shot(page, testInfo, '08-tracking-stopped');
    await testInfo.attach('09-event-sent-to-google-calendar.json', {
      body: JSON.stringify(event, null, 2),
      contentType: 'application/json',
    });
  } finally {
    await electron.dispose();
  }
});
