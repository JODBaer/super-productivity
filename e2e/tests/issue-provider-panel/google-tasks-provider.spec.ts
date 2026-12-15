import { expect, test } from '../../fixtures/test.fixture';

// The full import/sync flow needs the desktop app (Google sign-in has no web
// client) and is covered by e2e/electron/google-tasks-provider.spec.ts. The web
// app offers the provider and says where it works.
test('Google Tasks is offered in the web app and points to the desktop and mobile apps', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  await page.locator('.e2e-toggle-issue-provider-panel').click();
  await page.locator('issue-panel .mat-mdc-tab').last().click();
  await page.getByRole('button', { name: 'Google Tasks', exact: true }).click();
  const dialog = page.locator('dialog-edit-issue-provider');
  await expect(dialog).toContainText('Task lists to import');
  await expect(dialog).toContainText('Available in the desktop and mobile apps');
  await expect(
    dialog.getByRole('button', { name: 'Connect Google Account' }),
  ).toBeDisabled();
});
