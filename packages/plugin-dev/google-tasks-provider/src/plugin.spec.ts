import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import type {
  IssueProviderPluginDefinition,
  PluginHttp,
} from '@super-productivity/plugin-api';

let definition: IssueProviderPluginDefinition;
let helpers: typeof import('./plugin');

const API = 'https://tasks.googleapis.com/tasks/v1';

const createHttp = (): { [K in keyof PluginHttp]: ReturnType<typeof vi.fn> } => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn().mockResolvedValue({}),
  delete: vi.fn().mockResolvedValue({}),
  request: vi.fn(),
});

const asHttp = (http: ReturnType<typeof createHttp>): PluginHttp =>
  http as unknown as PluginHttp;

beforeAll(async () => {
  (globalThis as Record<string, unknown>).PluginAPI = {
    registerIssueProvider: vi.fn((def: IssueProviderPluginDefinition) => {
      definition = def;
    }),
    getOAuthToken: vi.fn().mockResolvedValue('mock-token'),
    translate: (key: string) => key,
  };
  helpers = await import('./plugin');
});

const pluginApi = (): { getOAuthToken: ReturnType<typeof vi.fn> } =>
  (globalThis as Record<string, unknown>).PluginAPI as {
    getOAuthToken: ReturnType<typeof vi.fn>;
  };

describe('Google Tasks provider', () => {
  beforeEach(() => {
    pluginApi().getOAuthToken.mockReset();
    pluginApi().getOAuthToken.mockResolvedValue('mock-token');
  });

  describe('auth', () => {
    it('requests only the Google Tasks scope', () => {
      const oauth = definition.configFields.find((f) => f.key === 'oauth');
      expect(oauth?.oauthConfig?.scopes).toEqual([
        'https://www.googleapis.com/auth/tasks',
      ]);
      expect(oauth?.oauthConfig?.webClientId).toBeUndefined();
    });

    it('sends the OAuth token as bearer header', async () => {
      await expect(definition.getHeaders({})).resolves.toEqual({
        Authorization: 'Bearer mock-token',
      });
    });

    it('fails without a token', async () => {
      pluginApi().getOAuthToken.mockResolvedValueOnce(null);
      await expect(definition.getHeaders({})).rejects.toThrow('ERR.NOT_CONNECTED');
    });
  });

  describe('ids and dates', () => {
    it('round-trips compound ids, ids containing the separator included', () => {
      expect(helpers.parseCompoundId(helpers.toCompoundId('L1', 'a::b'), 'x')).toEqual({
        listId: 'L1',
        taskId: 'a::b',
      });
      expect(helpers.parseCompoundId('plain', '@default')).toEqual({
        listId: '@default',
        taskId: 'plain',
      });
    });

    it('converts due dates without a timezone shift', () => {
      expect(helpers.dueToDay('2026-12-24T00:00:00.000Z')).toBe('2026-12-24');
      expect(helpers.dueToDay(undefined)).toBeUndefined();
      expect(helpers.dueToDay('garbage')).toBeUndefined();
      expect(helpers.dayToDue('2026-12-24')).toBe('2026-12-24T00:00:00.000Z');
      expect(helpers.dayToDue(null)).toBeNull();
    });
  });

  describe('reading', () => {
    it('lists open tasks of every configured list across pages', async () => {
      const http = createHttp();
      http.get.mockImplementation(
        (url: string, opts?: { params?: Record<string, string> }) => {
          if (url === `${API}/lists/L1/tasks` && !opts?.params?.pageToken) {
            return Promise.resolve({
              items: [
                { id: 't1', title: 'Buy milk', status: 'needsAction', webViewLink: 'u1' },
                { id: 't2', title: 'Done one', status: 'completed' },
                { id: 't3', title: '', status: 'needsAction' },
              ],
              nextPageToken: 'p2',
            });
          }
          if (url === `${API}/lists/L1/tasks`) {
            return Promise.resolve({
              items: [{ id: 't4', title: 'Child', status: 'needsAction', parent: 't1' }],
            });
          }
          if (url === `${API}/lists/L2/tasks`) {
            return Promise.resolve({
              items: [{ id: 't5', title: 'Call Anna', status: 'needsAction' }],
            });
          }
          return Promise.reject(new Error(`unexpected ${url}`));
        },
      );

      const results = await definition.getNewIssuesForBacklog!(
        { taskListIds: ['L1', 'L2'] },
        asHttp(http),
      );

      expect(results.map((r) => r.id)).toEqual(['L1::t1', 'L1::t4', 'L2::t5']);
      expect(results[1].parentId).toBe('L1::t1');
      expect(results[0].url).toBe('u1');
      // Adding imports from the search result, so it must carry the synced fields.
      expect(definition.extractSyncValues!(results[0] as never)).toEqual({
        title: 'Buy milk',
        notes: '',
        status: 'needsAction',
        due: null,
      });
      expect(http.get).toHaveBeenCalledWith(`${API}/lists/L1/tasks`, {
        params: { showCompleted: 'false', showHidden: 'false', maxResults: '100' },
      });
    });

    it('returns the open subtasks of a task', async () => {
      const http = createHttp();
      http.get.mockResolvedValue({
        items: [
          { id: 't1', title: 'Parent', status: 'needsAction' },
          { id: 't2', title: 'Child', status: 'needsAction', parent: 't1' },
          { id: 't3', title: 'Other child', status: 'needsAction', parent: 'x' },
        ],
      });
      const subTasks = await definition.getSubTasks!('L1::t1', {}, asHttp(http));
      expect(subTasks.map((r) => r.id)).toEqual(['L1::t2']);
      expect(subTasks[0].parentId).toBe('L1::t1');
    });

    it('filters search results by title', async () => {
      const http = createHttp();
      http.get.mockImplementation((url: string) =>
        url === `${API}/users/@me/lists/@default`
          ? Promise.resolve({ id: 'REAL' })
          : Promise.resolve({
              items: [
                { id: 't1', title: 'Buy milk', status: 'needsAction' },
                { id: 't2', title: 'Call Anna', status: 'needsAction' },
              ],
            }),
      );
      const results = await definition.searchIssues('anna', {}, asHttp(http));
      // The default-list alias resolves to the real id, so a task has one id only.
      expect(results.map((r) => r.id)).toEqual(['REAL::t2']);
      expect(http.get).toHaveBeenCalledWith(`${API}/lists/REAL/tasks`, expect.anything());
    });

    it('maps a task for display and sync', async () => {
      const http = createHttp();
      http.get.mockImplementation((url: string) =>
        url === `${API}/users/@me/lists`
          ? Promise.resolve({ items: [{ id: 'L1', title: 'Work' }] })
          : Promise.resolve({
              id: 't1',
              title: 'Buy milk',
              notes: '2 liters',
              status: 'completed',
              due: '2026-12-24T00:00:00.000Z',
              updated: '2026-12-15T10:00:00.000Z',
              webViewLink: 'https://tasks.google.com/task/t1',
            }),
      );

      const issue = await definition.getById('L1::t1', {}, asHttp(http));

      expect(issue).toMatchObject({
        id: 'L1::t1',
        title: 'Buy milk',
        body: '2 liters',
        url: 'https://tasks.google.com/task/t1',
        state: 'completed',
        status: 'completed',
        due: '2026-12-24',
        listTitle: 'Work',
        lastUpdated: Date.parse('2026-12-15T10:00:00.000Z'),
      });
      expect(definition.extractSyncValues!(issue)).toEqual({
        title: 'Buy milk',
        notes: '2 liters',
        status: 'completed',
        due: '2026-12-24',
      });
    });

    it('links back to the mail for tasks created from Gmail', async () => {
      const http = createHttp();
      http.get.mockImplementation((url: string) =>
        url === `${API}/users/@me/lists`
          ? Promise.resolve({ items: [] })
          : Promise.resolve({
              id: 't1',
              title: 'Reply to offer',
              links: [
                {
                  type: 'email',
                  description: 'Offer 2027',
                  link: 'https://mail.google.com/x',
                },
              ],
            }),
      );
      const issue = await definition.getById('L1::t1', {}, asHttp(http));
      expect(issue.emailUrl).toBe('https://mail.google.com/x');
      expect(issue.emailSubject).toBe('Offer 2027');
    });

    it('links back to the Keep note for migrated Keep reminders', async () => {
      const http = createHttp();
      http.get.mockImplementation((url: string) =>
        url === `${API}/users/@me/lists`
          ? Promise.resolve({ items: [] })
          : Promise.resolve({
              id: 't1',
              title: 'Call the dentist',
              due: '2026-12-18T00:00:00.000Z',
              links: [
                {
                  type: 'keep_note',
                  description: '',
                  link: 'https://keep.google.com/#NOTE/n1',
                },
              ],
            }),
      );
      const issue = await definition.getById('L1::t1', {}, asHttp(http));
      expect(issue.keepNoteUrl).toBe('https://keep.google.com/#NOTE/n1');
      // Keep sends no description: the link falls back to a fixed label.
      expect(issue.keepNoteTitle).toBe('DISPLAY.OPEN_KEEP_NOTE');
      expect(issue.emailUrl).toBeUndefined();
      expect(issue.due).toBe('2026-12-18');
    });

    it('reports a deleted task as deleted state', async () => {
      const http = createHttp();
      http.get.mockImplementation((url: string) =>
        url === `${API}/users/@me/lists`
          ? Promise.reject(new Error('offline'))
          : Promise.resolve({ id: 't1', title: 'x', deleted: true }),
      );
      const issue = await definition.getById('L1::t1', {}, asHttp(http));
      expect(definition.deletedStates).toContain(issue.state);
    });
  });

  describe('writing', () => {
    const mapping = (taskField: string) =>
      definition.fieldMappings!.find((m) => m.taskField === taskField)!;
    const ctx = { issueId: 'L1::t1' };

    it('maps done state both ways', () => {
      expect(mapping('isDone').toIssueValue(true, ctx)).toBe('completed');
      expect(mapping('isDone').toIssueValue(false, ctx)).toBe('needsAction');
      expect(mapping('isDone').toTaskValue('completed', ctx)).toBe(true);
      expect(mapping('isDone').toTaskValue('needsAction', ctx)).toBe(false);
    });

    it('pushes the local day of a scheduled time, never a cleared due date', () => {
      const local3pm = new Date(2026, 11, 24, 15, 0).getTime();
      expect(mapping('dueWithTime').toIssueValue(local3pm, ctx)).toBe('2026-12-24');
      expect(mapping('dueWithTime').toIssueValue(undefined, ctx)).toBeNull();
      // The remote has no time: pulling never sets one.
      expect(mapping('dueWithTime').toTaskValue('2026-12-24', ctx)).toBeUndefined();
      // It decides `due` before the dueDay mapping clears it.
      const order = definition.fieldMappings!.map((m) => m.taskField);
      expect(order.indexOf('dueWithTime')).toBeLessThan(order.indexOf('dueDay'));
    });

    it('patches only changed fields', async () => {
      const http = createHttp();
      await definition.updateIssue!(
        'L1::t1',
        { title: 'New', due: '2026-12-31' },
        {},
        asHttp(http),
      );
      expect(http.patch).toHaveBeenCalledWith(`${API}/lists/L1/tasks/t1`, {
        title: 'New',
        due: '2026-12-31T00:00:00.000Z',
      });
    });

    it('clears the completion time when reopening', async () => {
      const http = createHttp();
      await definition.updateIssue!(
        'L1::t1',
        { status: 'needsAction' },
        {},
        asHttp(http),
      );
      expect(http.patch).toHaveBeenCalledWith(`${API}/lists/L1/tasks/t1`, {
        status: 'needsAction',
        completed: null,
      });
    });

    it('clears the due date', async () => {
      const http = createHttp();
      await definition.updateIssue!('L1::t1', { due: null }, {}, asHttp(http));
      expect(http.patch).toHaveBeenCalledWith(`${API}/lists/L1/tasks/t1`, { due: null });
    });

    it('skips the request when nothing changed', async () => {
      const http = createHttp();
      await definition.updateIssue!('L1::t1', {}, {}, asHttp(http));
      expect(http.patch).not.toHaveBeenCalled();
    });

    it('creates tasks in the configured list', async () => {
      const http = createHttp();
      http.post.mockResolvedValue({ id: 'new', title: 'Hello', status: 'needsAction' });
      const res = await definition.createIssue!(
        'Hello',
        { writeTaskListId: 'L2' },
        asHttp(http),
      );
      expect(http.post).toHaveBeenCalledWith(`${API}/lists/L2/tasks`, { title: 'Hello' });
      expect(res.issueId).toBe('L2::new');
    });

    it('creates in the real id of the default list', async () => {
      const http = createHttp();
      http.get.mockResolvedValue({ id: 'REAL' });
      http.post.mockResolvedValue({ id: 'new', title: 'Hello', status: 'needsAction' });
      const res = await definition.createIssue!('Hello', {}, asHttp(http));
      expect(http.post).toHaveBeenCalledWith(`${API}/lists/REAL/tasks`, {
        title: 'Hello',
      });
      expect(res.issueId).toBe('REAL::new');
    });

    it('deletes by compound id', async () => {
      const http = createHttp();
      await definition.deleteIssue!('L1::t1', {}, asHttp(http));
      expect(http.delete).toHaveBeenCalledWith(`${API}/lists/L1/tasks/t1`);
    });
  });
});
