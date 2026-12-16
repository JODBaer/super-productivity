import { Task } from '@super-productivity/plugin-api';
import { planImport } from './plan-import';
import { ImportApi, runImport } from './run-import';
import { KeepNote } from '../parse/from-keep';

const keepNote = (fields: Partial<KeepNote>): KeepNote => ({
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

const fakeApi = (projects: { id: string; title: string }[] = []) => {
  const tasks: Partial<Task>[] = [];
  const updates: [string, Partial<Task>][] = [];
  let n = 0;
  const api = {
    getAllTags: jest.fn(async () => [
      { id: 'TODAY', title: 'Today' },
      { id: 'tag-home', title: 'home' },
    ]),
    addTag: jest.fn(async () => 'tag-new'),
    getAllProjects: jest.fn(async () => projects),
    addProject: jest.fn(async () => 'p-new'),
    batchUpdateForProject: jest.fn(async ({ projectId, operations }) => {
      const createdTaskIds: Record<string, string> = {};
      for (const op of operations) {
        if (op.type !== 'create') continue;
        const id = `task-${n++}`;
        createdTaskIds[op.tempId] = id;
        const parent = op.data.parentId;
        tasks.push({
          id,
          projectId,
          parentId: parent ? (createdTaskIds[parent] ?? parent) : undefined,
        });
      }
      return { success: true, createdTaskIds };
    }),
    updateTask: jest.fn(async (id: string, changes: Partial<Task>) => {
      updates.push([id, changes]);
    }),
    getTasks: jest.fn(async () => tasks as Task[]),
  };
  return { api: api as unknown as ImportApi, tasks, updates, raw: api };
};

const strings = { footer: (d: string) => d };

describe('runImport', () => {
  it('creates the Google Keep project, the tasks and the tags', async () => {
    const { api, updates, raw } = fakeApi();
    const plan = planImport(
      [
        keepNote({
          title: 'List',
          checklist: [{ text: 'a', isChecked: false }],
          labels: ['Home', 'Today'],
        }),
      ],
      strings,
    );
    const result = await runImport(api, plan, () => undefined);
    expect(raw.addProject).toHaveBeenCalledWith({ title: 'Google Keep' });
    // "Today" gets a real tag, never the virtual Today tag
    expect(raw.addTag).toHaveBeenCalledWith({ title: 'Today' });
    expect(updates).toEqual([['task-0', { tagIds: ['tag-home', 'tag-new'] }]]);
    expect(result).toMatchObject({
      projectId: 'p-new',
      landedTaskCount: 1,
      landedSubTaskCount: 1,
      createdTagTitles: ['Today'],
      errorMessage: null,
    });
  });

  it('adds to an existing Google Keep project and counts only the new tasks', async () => {
    const { api, tasks, raw } = fakeApi([{ id: 'p-keep', title: 'google keep' }]);
    tasks.push({ id: 'old', projectId: 'p-keep' });
    const result = await runImport(
      api,
      planImport([keepNote({ title: 'New' })], strings),
      () => undefined,
    );
    expect(raw.addProject).not.toHaveBeenCalled();
    expect(result).toMatchObject({ projectId: 'p-keep', landedTaskCount: 1 });
  });

  it('reports an error without losing the counts', async () => {
    const { api, raw } = fakeApi();
    raw.updateTask.mockRejectedValueOnce(new Error('boom'));
    const result = await runImport(
      api,
      planImport([keepNote({ labels: ['home'] })], strings),
      () => undefined,
    );
    expect(result.errorMessage).toBe('boom');
    expect(result.landedTaskCount).toBe(1);
  });
});
