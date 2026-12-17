import { MAX_TITLE_LENGTH, parseKeepFiles, shortenTitle } from './from-keep';

const note = (fields: Record<string, unknown>): string =>
  JSON.stringify({
    color: 'DEFAULT',
    isTrashed: false,
    isPinned: false,
    isArchived: false,
    userEditedTimestampUsec: 1700000000000000,
    createdTimestampUsec: 1690000000000000,
    ...fields,
  });

describe('parseKeepFiles', () => {
  it('reads a text note with labels and links', () => {
    const model = parseKeepFiles(
      [
        {
          name: 'Takeout/Keep/Idea.json',
          text: note({
            title: 'Idea',
            textContent: 'A garden\r\nwith bees',
            labels: [{ name: 'Ideas' }, { name: 'Ideas' }],
            annotations: [
              { source: 'WEBLINK', title: 'Bees', url: 'https://example.com/bees' },
              { source: 'SHEETS', url: 'not-a-url' },
            ],
            attachments: [{ filePath: 'x.jpg', mimetype: 'image/jpeg' }],
          }),
        },
      ],
      'Untitled',
    );
    expect(model?.notes).toEqual([
      {
        extId: 'Idea',
        title: 'Idea',
        isTitleDerived: false,
        text: 'A garden\nwith bees',
        checklist: [],
        labels: ['Ideas'],
        links: [{ title: 'Bees', url: 'https://example.com/bees' }],
        isPinned: false,
        isArchived: false,
        editedAt: 1700000000000,
        attachmentCount: 1,
      },
    ]);
  });

  it('reads checklists and takes the first line as title when there is none', () => {
    const model = parseKeepFiles(
      [
        {
          name: 'a.json',
          text: note({
            title: '',
            listContent: [
              { text: 'Milk', isChecked: false },
              { text: 'Bread', isChecked: true },
              { text: '  ', isChecked: false },
            ],
          }),
        },
        { name: 'b.json', text: note({ textContent: '\nFirst thought\nmore' }) },
      ],
      'Untitled',
    );
    const [a, b] = model!.notes;
    expect(a.title).toBe('Milk');
    expect(a.isTitleDerived).toBe(true);
    expect(a.checklist).toEqual([
      { text: 'Milk', isChecked: false },
      { text: 'Bread', isChecked: true },
    ]);
    expect(b.title).toBe('First thought');
  });

  it('skips trashed and empty notes, counts them, and ignores other files', () => {
    const model = parseKeepFiles(
      [
        { name: 't.json', text: note({ title: 'Old', isTrashed: true }) },
        { name: 'img.json', text: note({ title: '', textContent: '' }) },
        { name: 'Labels.txt.json', text: '["x"]' },
        { name: 'broken.json', text: '{' },
        { name: 'ok.json', text: note({ title: 'Ok', textContent: 'x' }) },
      ],
      'Untitled',
    );
    expect(model?.notes.map((n) => n.title)).toEqual(['Ok']);
    expect(model?.skippedTrashedCount).toBe(1);
    expect(model?.skippedEmptyCount).toBe(1);
  });

  it('returns null when no file is a Keep note', () => {
    expect(parseKeepFiles([{ name: 'x.json', text: '{"a":1}' }], 'U')).toBeNull();
  });

  it('sorts pinned first, then the most recently edited', () => {
    const model = parseKeepFiles(
      [
        {
          name: '1.json',
          text: note({ title: 'old', userEditedTimestampUsec: 1 * 1e15 }),
        },
        {
          name: '2.json',
          text: note({ title: 'new', userEditedTimestampUsec: 2 * 1e15 }),
        },
        {
          name: '3.json',
          text: note({ title: 'pinned', isPinned: true, userEditedTimestampUsec: 1e12 }),
        },
      ],
      'U',
    );
    expect(model?.notes.map((n) => n.title)).toEqual(['pinned', 'new', 'old']);
  });
});

describe('shortenTitle', () => {
  it('cuts long lines at a word boundary', () => {
    const title = shortenTitle(`${'word '.repeat(60)}end`);
    expect(title.length).toBeLessThanOrEqual(MAX_TITLE_LENGTH + 1);
    expect(title.endsWith('word…')).toBe(true);
  });
});
