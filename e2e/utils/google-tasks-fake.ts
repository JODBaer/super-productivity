import { Page, Route } from '@playwright/test';

// Google Tasks has no E2E harness, so a stateful `page.route` fake answers with
// the real wire shapes of the Tasks API v1 (checked against the live API
// 2026-12). The OAuth sign-in itself runs in the system browser; tests seed the
// token the way a finished sign-in leaves it.

const API = 'https://tasks.googleapis.com/tasks/v1';

interface FakeTask {
  id: string;
  title: string;
  status: 'needsAction' | 'completed';
  notes?: string;
  due?: string;
  parent?: string;
  updated: string;
  completed?: string | null;
  webViewLink: string;
  links?: { type: string; description: string; link: string }[];
}

export const createFakeGoogleTasks = (): {
  lists: { id: string; title: string }[];
  tasks: Map<string, FakeTask[]>;
  patches: { listId: string; taskId: string; body: Record<string, unknown> }[];
} => ({
  lists: [
    { id: 'L1', title: 'My Tasks' },
    { id: 'L2', title: 'Work' },
  ],
  tasks: new Map([
    [
      'L1',
      [
        {
          id: 't1',
          title: 'Reply to the offer',
          status: 'needsAction',
          notes: 'Created from Gmail',
          // Due today, so the imported task lands in Today.
          due: `${new Date().toLocaleDateString('en-CA')}T00:00:00.000Z`,
          updated: '2026-12-15T10:00:00.000Z',
          webViewLink: 'https://tasks.google.com/task/t1',
          links: [
            {
              type: 'email',
              description: 'Offer 2027',
              link: 'https://mail.google.com/mail/#all/abc',
            },
          ],
        },
        {
          // A Google Keep reminder: Keep saves reminders as tasks, titled
          // "note title – note text", with a read-only link back to the note.
          // Shape checked against a real Keep reminder 2026-12.
          id: 't4',
          title: 'Dentist – call before Friday',
          status: 'needsAction',
          due: `${new Date().toLocaleDateString('en-CA')}T00:00:00.000Z`,
          updated: '2026-12-15T10:00:00.000Z',
          webViewLink: 'https://tasks.google.com/task/t4',
          links: [
            {
              type: 'keep_note',
              description: '',
              link: 'https://keep.google.com/u/0/#NOTE/n1',
            },
          ],
        },
        {
          id: 't2',
          title: 'Check the numbers',
          status: 'needsAction',
          parent: 't1',
          updated: '2026-12-15T10:00:00.000Z',
          webViewLink: 'https://tasks.google.com/task/t2',
        },
      ],
    ],
    [
      'L2',
      [
        {
          id: 't3',
          title: 'Write the weekly report',
          status: 'needsAction',
          updated: '2026-12-15T10:00:00.000Z',
          webViewLink: 'https://tasks.google.com/task/t3',
        },
      ],
    ],
  ]),
  patches: [],
});

export type FakeGoogleTasks = ReturnType<typeof createFakeGoogleTasks>;

export const installFakeGoogleTasks = async (
  page: Page,
  fake: FakeGoogleTasks,
): Promise<void> => {
  await page.route(`${API}/**`, async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = decodeURIComponent(url.pathname.replace('/tasks/v1', ''));
    if (path === '/users/@me/lists') {
      return route.fulfill({ json: { items: fake.lists } });
    }
    if (path === '/users/@me/lists/@default') {
      return route.fulfill({ json: fake.lists[0] });
    }
    const m = path.match(/^\/lists\/([^/]+)\/tasks(?:\/([^/]+))?$/);
    if (!m) return route.fulfill({ status: 404, json: {} });
    const listId = m[1] === '@default' ? fake.lists[0].id : m[1];
    const tasks = fake.tasks.get(listId) ?? [];
    const task = m[2] ? tasks.find((t) => t.id === m[2]) : undefined;
    if (req.method() === 'GET' && !m[2]) {
      const showCompleted = url.searchParams.get('showCompleted') !== 'false';
      return route.fulfill({
        json: { items: tasks.filter((t) => showCompleted || t.status !== 'completed') },
      });
    }
    if (!task) return route.fulfill({ status: 404, json: {} });
    if (req.method() === 'PATCH') {
      const body = req.postDataJSON() as Record<string, unknown>;
      fake.patches.push({ listId, taskId: task.id, body });
      Object.assign(task, body, { updated: new Date().toISOString() });
    }
    return route.fulfill({ json: task });
  });
};

/** What a finished "Connect Google Account" leaves in the local token store. */
export const seedOAuthToken = async (page: Page): Promise<void> => {
  await page.evaluate(
    () =>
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
            'google-tasks-provider__oauth',
          );
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
  );
};
