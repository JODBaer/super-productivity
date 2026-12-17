import { KeepNote } from '../parse/from-keep';
import { BATCH_CHUNK_SIZE, buildTaskNotes, planImport } from './plan-import';

const strings = { footer: (date: string) => `From Keep, ${date}` };

const keepNote = (fields: Partial<KeepNote> = {}): KeepNote => ({
  extId: 'x',
  title: 'Title',
  isTitleDerived: false,
  text: '',
  checklist: [],
  labels: [],
  links: [],
  isPinned: false,
  isArchived: false,
  editedAt: null,
  attachmentCount: 0,
  ...fields,
});

describe('buildTaskNotes', () => {
  it('combines text, links and the edit day', () => {
    const notes = buildTaskNotes(
      keepNote({
        text: 'Body',
        links: [{ title: '', url: 'https://a.b' }],
        editedAt: new Date(2021, 2, 4, 12).getTime(),
      }),
      strings,
    );
    expect(notes).toBe('Body\n\n- [https://a.b](https://a.b)\n\n_From Keep, 2021-03-04_');
  });

  it('leaves out text that is only the title', () => {
    expect(buildTaskNotes(keepNote({ title: 'Same', text: 'Same' }), strings)).toBe('');
  });
});

describe('planImport', () => {
  it('creates a task per note, sub-tasks for checklist items and tags for labels', () => {
    const plan = planImport(
      [
        keepNote({
          title: 'Shopping',
          checklist: [
            { text: 'Milk', isChecked: false },
            { text: 'Bread', isChecked: true },
          ],
          labels: ['Home'],
        }),
        keepNote({ title: 'Idea', text: 'More', labels: ['home', 'Ideas'] }),
      ],
      strings,
    );
    expect(plan.noteCount).toBe(2);
    expect(plan.subTaskCount).toBe(2);
    expect(plan.batchChunks).toEqual([
      [
        {
          type: 'create',
          tempId: 'temp-n0',
          data: { title: 'Shopping', notes: undefined },
        },
        {
          type: 'create',
          tempId: 'temp-n0-0',
          data: { title: 'Milk', isDone: undefined, parentId: 'temp-n0' },
        },
        {
          type: 'create',
          tempId: 'temp-n0-1',
          data: { title: 'Bread', isDone: true, parentId: 'temp-n0' },
        },
        { type: 'create', tempId: 'temp-n1', data: { title: 'Idea', notes: 'More' } },
      ],
    ]);
    expect(plan.tagTitles).toEqual(['Home', 'Ideas']);
    expect(plan.tagFollowUps).toEqual([
      { tempId: 'temp-n0', tagTitles: ['Home'] },
      { tempId: 'temp-n1', tagTitles: ['home', 'Ideas'] },
    ]);
  });

  it('chunks the operations', () => {
    const notes = Array.from({ length: BATCH_CHUNK_SIZE + 1 }, () => keepNote());
    expect(planImport(notes, strings).batchChunks.map((c) => c.length)).toEqual([
      BATCH_CHUNK_SIZE,
      1,
    ]);
  });
});
