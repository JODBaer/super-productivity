import { deflateRawSync } from 'zlib';
import { expect, test } from '../../fixtures/test.fixture';
import { ImportPage } from '../../pages/import.page';
import { waitForPluginAssets } from '../../helpers/plugin-test.helpers';

/** A Google Takeout zip: deflated entries under Takeout/Keep/, like the real export. */
const takeoutZip = (files: [path: string, text: string][]): Buffer => {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [path, text] of files) {
    const name = Buffer.from(path, 'utf8');
    const raw = Buffer.from(text, 'utf8');
    const data = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(centrals.length / 2, 8);
  eocd.writeUInt16LE(centrals.length / 2, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
};

const keepNote = (fields: Record<string, unknown>): string =>
  JSON.stringify({
    color: 'DEFAULT',
    isTrashed: false,
    isPinned: false,
    isArchived: false,
    userEditedTimestampUsec: 1700000000000000,
    createdTimestampUsec: 1690000000000000,
    ...fields,
  });

test.describe('Google Keep import plugin', () => {
  test('imports the picked notes of a Takeout export into a Google Keep project', async ({
    page,
    workViewPage,
    projectPage,
    taskPage,
  }) => {
    test.setTimeout(90000);
    await workViewPage.waitForTaskList();
    if (!(await waitForPluginAssets(page))) {
      throw new Error('Plugin assets not available — run `npm run plugins:build`');
    }

    const zip = takeoutZip([
      [
        'Takeout/Keep/Garden plan.json',
        keepNote({
          title: 'Garden plan',
          textContent: 'Bees need flowers all year',
          isPinned: true,
          labels: [{ name: 'Ideas' }],
        }),
      ],
      [
        'Takeout/Keep/Packing list.json',
        keepNote({
          title: 'Packing list',
          listContent: [
            { text: 'Tent', isChecked: false },
            { text: 'Stove', isChecked: true },
          ],
        }),
      ],
      [
        'Takeout/Keep/Old idea.json',
        keepNote({
          title: 'Old idea',
          textContent: 'archived',
          isArchived: true,
        }),
      ],
      ['Takeout/Keep/Gone.json', keepNote({ title: 'Gone', isTrashed: true })],
      ['Takeout/Keep/Labels.txt', 'Ideas'],
    ]);

    const importPage = new ImportPage(page);
    await importPage.navigateToImportPage();
    await page
      .locator('file-imex button', { hasText: 'Import from Google Keep' })
      .click();

    const frame = page.frameLocator('plugin-index iframe');
    await frame.locator('input[type="file"]').setInputFiles({
      name: 'takeout-20261216.zip',
      mimeType: 'application/zip',
      buffer: zip,
    });
    await frame.getByRole('button', { name: 'Load notes' }).click();

    // pinned notes are preselected; archived ones hidden; trashed ones skipped
    await expect(frame.getByText('1 of 3 notes selected')).toBeVisible();
    await expect(frame.getByText('Old idea')).toBeHidden();
    await expect(frame.getByText("Notes in Keep's trash skipped: 1.")).toBeVisible();
    await frame.getByRole('searchbox').fill('tent');
    await frame.getByRole('button', { name: 'Select all shown' }).click();
    await expect(frame.getByText('2 of 3 notes selected')).toBeVisible();

    await frame.getByRole('button', { name: 'Import selected (2)' }).click();
    await expect(frame.getByRole('heading', { name: 'Import finished' })).toBeVisible({
      timeout: 30000,
    });
    await expect(
      frame.getByText(
        '2 of 2 notes and 2 of 2 checklist items are now in “Google Keep”.',
      ),
    ).toBeVisible();

    await frame.getByRole('button', { name: 'Open “Google Keep”' }).click();
    await expect(page).toHaveURL(/#\/project\/[^/]+\/tasks/);
    await expect(projectPage.workCtxTitle).toContainText('Google Keep');
    const garden = taskPage.getTaskByText('Garden plan').first();
    await expect(garden).toBeVisible();
    expect(await taskPage.taskHasTag(garden, 'Ideas')).toBe(true);
    // `.last()`: the parent task element contains its sub-tasks' text too
    await expect(taskPage.getTaskByText('Packing list').first()).toBeVisible();
    expect(await taskPage.isTaskDone(taskPage.getTaskByText('Stove').last())).toBe(true);
    expect(await taskPage.isTaskDone(taskPage.getTaskByText('Tent').last())).toBe(false);
    await expect(taskPage.getTaskByText('Old idea')).toHaveCount(0);
  });
});
