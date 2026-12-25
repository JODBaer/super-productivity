import type {
  OAuthFlowConfig,
  OAuthTokenResult,
  PluginFieldMapping,
  PluginHttp,
  PluginIssue,
  PluginSearchResult,
} from '@super-productivity/plugin-api';
import { asConfig, canConnect, registerIssueProvider, t } from '../../issue-provider-kit';

declare const PluginAPI: {
  startOAuthFlow(config: OAuthFlowConfig): Promise<OAuthTokenResult>;
  getOAuthToken(): Promise<string | null>;
};

const GOOGLE_TASKS_API = 'https://tasks.googleapis.com/tasks/v1';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const TASKS_SCOPE = 'https://www.googleapis.com/auth/tasks';

// Shared OAuth client of this fork's own Google Cloud project ("Super
// Productivity Tasks", Tasks API enabled, consent screen in production), so
// users can sign in without creating a Google Cloud project themselves. The
// bundled Google Calendar client can't be reused: its project has no Tasks API.
// Desktop only: the project has no Android/iOS client, and the web build has no
// webClientId (durable web OAuth needs a confidential secret). Users can still
// set their own client under the advanced options.
// NOT A SECRET: a "Desktop" OAuth client is a public client (RFC 8252); PKCE and
// the redirect URI restrictions are the security mechanisms.
const CLIENT_ID =
  '300561357279-3m1439t5b5oro5qb20ouspk4tp0ni2s3.apps.googleusercontent.com';
const CLIENT_SECRET = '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';

const STATUS_OPEN = 'needsAction';
const STATUS_DONE = 'completed';
const STATE_DELETED = 'deleted';
const DEFAULT_LIST = '@default';
const PAGE_SIZE = '100';
const MAX_PAGES = 10;

// --- Config ---

interface GoogleTasksConfig {
  taskListIds?: string[];
  writeTaskListId?: string;
}

const getReadListIds = (cfg: GoogleTasksConfig): string[] =>
  cfg.taskListIds?.length ? cfg.taskListIds : [DEFAULT_LIST];

const getWriteListId = (cfg: GoogleTasksConfig): string =>
  cfg.writeTaskListId || DEFAULT_LIST;

// --- Compound IDs ---
// A Google task id is only unique within its list, and every request needs the
// list id. Format: "listId::taskId".

const COMPOUND_SEP = '::';

export const toCompoundId = (listId: string, taskId: string): string =>
  `${listId}${COMPOUND_SEP}${taskId}`;

export const parseCompoundId = (
  id: string,
  fallbackListId: string,
): { listId: string; taskId: string } => {
  const sep = id.indexOf(COMPOUND_SEP);
  if (sep === -1) return { listId: fallbackListId, taskId: id };
  return { listId: id.slice(0, sep), taskId: id.slice(sep + COMPOUND_SEP.length) };
};

// --- API types ---

interface GoogleTaskLink {
  type?: string;
  description?: string;
  link?: string;
}

interface GoogleTask {
  id: string;
  title?: string;
  notes?: string;
  status?: typeof STATUS_OPEN | typeof STATUS_DONE;
  /** RFC 3339; Google keeps only the date, the time is always 00:00:00Z. */
  due?: string;
  updated?: string;
  parent?: string;
  deleted?: boolean;
  hidden?: boolean;
  webViewLink?: string;
  /**
   * Read-only links to where the task came from: `email` (Gmail's "Add to
   * Tasks") or `keep_note` (a Google Keep reminder, migrated to Tasks since
   * Oct 2025).
   */
  links?: GoogleTaskLink[];
}

interface GoogleTaskList {
  id: string;
  title?: string;
}

interface GooglePage<T> {
  items?: T[];
  nextPageToken?: string;
}

// --- Helpers ---

const taskListsUrl = `${GOOGLE_TASKS_API}/users/@me/lists`;

const tasksUrl = (listId: string, taskId?: string): string => {
  const base = `${GOOGLE_TASKS_API}/lists/${encodeURIComponent(listId)}/tasks`;
  return taskId ? `${base}/${encodeURIComponent(taskId)}` : base;
};

/** `YYYY-MM-DD` from Google's due timestamp, which carries only a date. */
export const dueToDay = (due: string | undefined | null): string | undefined =>
  typeof due === 'string' && /^\d{4}-\d{2}-\d{2}/.test(due)
    ? due.slice(0, 10)
    : undefined;

/** The device-local `YYYY-MM-DD` day of a timestamp. */
export const toLocalDay = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Google's due format for a `YYYY-MM-DD` day; null clears the due date. */
export const dayToDue = (day: string | undefined | null): string | null =>
  day ? `${day}T00:00:00.000Z` : null;

const fetchAllPages = async <T>(
  http: PluginHttp,
  url: string,
  params: Record<string, string>,
): Promise<T[]> => {
  const items: T[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await http.get<GooglePage<T>>(url, {
      params: { ...params, maxResults: PAGE_SIZE, ...(pageToken ? { pageToken } : {}) },
    });
    items.push(...(res.items || []));
    pageToken = res.nextPageToken;
    if (!pageToken) break;
  }
  return items;
};

// '@default' is an alias of the user's first list. Ids must use the real list id,
// or one Google task would get two compound ids (alias and real) and could be
// imported twice when the real list is also selected.
// One extra request per poll; not cached, so switching accounts can't keep a stale id.
const resolveListId = async (http: PluginHttp, listId: string): Promise<string> =>
  listId === DEFAULT_LIST
    ? (await http.get<GoogleTaskList>(`${taskListsUrl}/${DEFAULT_LIST}`)).id
    : listId;

const fetchListTitles = async (http: PluginHttp): Promise<Map<string, string>> => {
  const lists = await fetchAllPages<GoogleTaskList>(http, taskListsUrl, {});
  return new Map(lists.map((l) => [l.id, l.title || l.id]));
};

// Adding a task imports from this result (field mappings and the first synced
// values), so it carries the same raw fields as getById.
const mapToSearchResult = (task: GoogleTask, listId: string): PluginSearchResult => ({
  id: toCompoundId(listId, task.id),
  title: task.title || '',
  url: task.webViewLink,
  status: task.status || STATUS_OPEN,
  description: task.notes,
  notes: task.notes || '',
  due: dueToDay(task.due),
  lastUpdated: task.updated ? new Date(task.updated).getTime() : undefined,
  ...(task.parent ? { parentId: toCompoundId(listId, task.parent) } : {}),
});

/** Open tasks of all configured lists. */
const fetchOpenTasks = async (
  http: PluginHttp,
  cfg: GoogleTasksConfig,
): Promise<PluginSearchResult[]> => {
  const listIds = [
    ...new Set(
      await Promise.all(getReadListIds(cfg).map((id) => resolveListId(http, id))),
    ),
  ];
  const perList = await Promise.all(
    listIds.map(async (listId) => {
      const tasks = await fetchAllPages<GoogleTask>(http, tasksUrl(listId), {
        showCompleted: 'false',
        showHidden: 'false',
      });
      return tasks
        .filter((task) => !task.deleted && task.status !== STATUS_DONE && !!task.title)
        .map((task) => mapToSearchResult(task, listId));
    }),
  );
  return perList.flat();
};

const mapToIssue = (
  task: GoogleTask,
  listId: string,
  listTitle?: string,
): PluginIssue => {
  const dueDay = dueToDay(task.due);
  const findLink = (type: string): GoogleTaskLink | undefined =>
    task.links?.find((l) => l.type === type && !!l.link);
  const emailLink = findLink('email');
  const keepLink = findLink('keep_note');
  return {
    id: toCompoundId(listId, task.id),
    title: task.title || '',
    body: task.notes || '',
    url: task.webViewLink,
    state: task.deleted ? STATE_DELETED : task.status || STATUS_OPEN,
    lastUpdated: task.updated ? new Date(task.updated).getTime() : undefined,
    // Raw fields, read by the field mappings and extractSyncValues.
    notes: task.notes || '',
    status: task.status || STATUS_OPEN,
    due: dueDay,
    // Display-only fields.
    listTitle,
    emailUrl: emailLink?.link,
    emailSubject: emailLink
      ? emailLink.description || t('DISPLAY.OPEN_EMAIL')
      : undefined,
    keepNoteUrl: keepLink?.link,
    keepNoteTitle: keepLink
      ? keepLink.description || t('DISPLAY.OPEN_KEEP_NOTE')
      : undefined,
    dueFormatted: dueDay ? new Date(`${dueDay}T00:00:00`).toLocaleDateString() : '',
    statusLabel: task.status === STATUS_DONE ? t('STATUS.COMPLETED') : t('STATUS.OPEN'),
  };
};

const loadTaskLists = async (
  _config: Record<string, unknown>,
  http: PluginHttp,
): Promise<{ label: string; value: string }[]> => {
  const lists = await fetchAllPages<GoogleTaskList>(http, taskListsUrl, {});
  return lists.map((l) => ({ label: l.title || l.id, value: l.id }));
};

// --- Plugin registration ---

registerIssueProvider({
  configFields: [
    {
      // Bring-your-own Google Cloud OAuth client (desktop app only); the host
      // applies `oauthOverrides` to oauthConfig. Empty uses the built-in client.
      key: 'oauthOverrides.clientId',
      type: 'input',
      label: t('CFG.CUSTOM_CLIENT_ID'),
      description: t('CFG.CUSTOM_CLIENT_DESCRIPTION'),
      advanced: true,
    },
    {
      key: 'oauthOverrides.clientSecret',
      type: 'password',
      label: t('CFG.CUSTOM_CLIENT_SECRET'),
      advanced: true,
    },
    {
      key: 'oauth',
      type: 'oauthButton',
      label: t('CFG.CONNECT'),
      oauthConfig: {
        authUrl: GOOGLE_AUTH_URL,
        tokenUrl: GOOGLE_TOKEN_URL,
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        // No webClientId, like Google Calendar: durable web OAuth would need a
        // confidential client secret, which browser JS cannot keep.
        scopes: [TASKS_SCOPE],
        extraAuthParams: { access_type: 'offline', prompt: 'consent' },
      },
    },
    {
      key: 'taskListIds',
      type: 'multiSelect',
      label: t('CFG.TASK_LISTS'),
      description: t('CFG.TASK_LISTS_DESCRIPTION'),
      required: true,
      options: [{ label: 'My Tasks', value: DEFAULT_LIST }],
      loadOptions: loadTaskLists,
    },
    {
      key: 'writeTaskListId',
      type: 'select',
      label: t('CFG.WRITE_TASK_LIST'),
      description: t('CFG.WRITE_TASK_LIST_DESCRIPTION'),
      required: false,
      options: [{ label: 'My Tasks', value: DEFAULT_LIST }],
      loadOptions: loadTaskLists,
    },
  ],

  async getHeaders(): Promise<Record<string, string>> {
    const token = await PluginAPI.getOAuthToken();
    if (!token) {
      throw new Error(t('ERR.NOT_CONNECTED'));
    }
    return { Authorization: `Bearer ${token}` };
  },

  async searchIssues(
    searchTerm: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginSearchResult[]> {
    const tasks = await fetchOpenTasks(http, asConfig<GoogleTasksConfig>(config));
    const term = searchTerm.trim().toLowerCase();
    return term ? tasks.filter((task) => task.title.toLowerCase().includes(term)) : tasks;
  },

  async getById(
    issueId: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginIssue> {
    const cfg = asConfig<GoogleTasksConfig>(config);
    const { listId, taskId } = parseCompoundId(issueId, getWriteListId(cfg));
    const [task, listTitles] = await Promise.all([
      http.get<GoogleTask>(tasksUrl(listId, taskId)),
      // List names are cosmetic; a failed lookup must not fail the refresh.
      fetchListTitles(http).catch(() => new Map<string, string>()),
    ]);
    return mapToIssue(task, listId, listTitles.get(listId));
  },

  // The web link is returned by the API, not derivable from the ids: '' makes the
  // host read `url` through getById.
  getIssueLink(): string {
    return '';
  },

  testConnection: (_config, http) =>
    canConnect(() => http.get(taskListsUrl, { params: { maxResults: '1' } })),

  getNewIssuesForBacklog(
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginSearchResult[]> {
    return fetchOpenTasks(http, asConfig<GoogleTasksConfig>(config));
  },

  // Open subtasks come along when their parent task is added.
  async getSubTasks(
    issueId: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginSearchResult[]> {
    const cfg = asConfig<GoogleTasksConfig>(config);
    const { listId, taskId } = parseCompoundId(issueId, getWriteListId(cfg));
    const tasks = await fetchAllPages<GoogleTask>(http, tasksUrl(listId), {
      showCompleted: 'false',
      showHidden: 'false',
    });
    return tasks
      .filter((task) => task.parent === taskId && !task.deleted && !!task.title)
      .map((task) => mapToSearchResult(task, listId));
  },

  issueDisplay: [
    { field: 'title', label: t('DISPLAY.TITLE'), type: 'link', linkField: 'url' },
    {
      field: 'emailSubject',
      label: t('DISPLAY.EMAIL'),
      type: 'link',
      linkField: 'emailUrl',
      hideEmpty: true,
    },
    {
      field: 'keepNoteTitle',
      label: t('DISPLAY.KEEP_NOTE'),
      type: 'link',
      linkField: 'keepNoteUrl',
      hideEmpty: true,
    },
    { field: 'listTitle', label: t('DISPLAY.LIST'), type: 'text', hideEmpty: true },
    { field: 'dueFormatted', label: t('DISPLAY.DUE'), type: 'text', hideEmpty: true },
    { field: 'statusLabel', label: t('DISPLAY.STATUS'), type: 'text' },
    { field: 'body', label: t('DISPLAY.NOTES'), type: 'markdown', hideEmpty: true },
  ],

  fieldMappings: [
    {
      taskField: 'isDone',
      issueField: 'status',
      defaultDirection: 'both',
      toIssueValue: (taskValue: unknown): string =>
        taskValue ? STATUS_DONE : STATUS_OPEN,
      toTaskValue: (issueValue: unknown): boolean => issueValue === STATUS_DONE,
    },
    {
      taskField: 'title',
      issueField: 'title',
      defaultDirection: 'both',
      toIssueValue: (taskValue: unknown): string => (taskValue as string) ?? '',
      toTaskValue: (issueValue: unknown): string => (issueValue as string) ?? '',
    },
    {
      taskField: 'notes',
      issueField: 'notes',
      defaultDirection: 'both',
      toIssueValue: (taskValue: unknown): string => (taskValue as string) || '',
      toTaskValue: (issueValue: unknown): string => (issueValue as string) || '',
    },
    {
      // Google Tasks keeps a due date without a time. A time set here still
      // moves the Google task to that day; it must not clear its due date.
      // Listed before dueDay, so this mapping decides `due` when both change.
      // Pulling never sets a time (the remote has none).
      taskField: 'dueWithTime',
      issueField: 'due',
      defaultDirection: 'both',
      toIssueValue: (taskValue: unknown): string | null =>
        typeof taskValue === 'number' ? toLocalDay(taskValue) : null,
      toTaskValue: (): undefined => undefined,
    },
    {
      taskField: 'dueDay',
      issueField: 'due',
      defaultDirection: 'both',
      mutuallyExclusive: ['dueWithTime'],
      toIssueValue: (taskValue: unknown): string | null => (taskValue as string) || null,
      toTaskValue: (issueValue: unknown): string | undefined =>
        (issueValue as string) || undefined,
    },
  ] satisfies PluginFieldMapping[],

  extractSyncValues(issue: PluginIssue): Record<string, unknown> {
    return {
      title: issue.title || '',
      notes: (issue.notes as string) || '',
      status: (issue.status as string) || STATUS_OPEN,
      due: (issue.due as string) || null,
    };
  },

  async updateIssue(
    id: string,
    changes: Record<string, unknown>,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<void> {
    const cfg = asConfig<GoogleTasksConfig>(config);
    const { listId, taskId } = parseCompoundId(id, getWriteListId(cfg));
    const patch: Record<string, unknown> = {};
    if (changes.title !== undefined) patch.title = changes.title;
    if (changes.notes !== undefined) patch.notes = changes.notes;
    if (changes.due !== undefined) patch.due = dayToDue(changes.due as string | null);
    if (changes.status !== undefined) {
      const isDone = changes.status === STATUS_DONE;
      patch.status = isDone ? STATUS_DONE : STATUS_OPEN;
      // Reopening needs `completed` cleared, or Google keeps the task completed.
      if (!isDone) patch.completed = null;
    }
    if (Object.keys(patch).length > 0) {
      await http.patch(tasksUrl(listId, taskId), patch);
    }
  },

  async createIssue(title: string, config: Record<string, unknown>, http: PluginHttp) {
    const listId = await resolveListId(
      http,
      getWriteListId(asConfig<GoogleTasksConfig>(config)),
    );
    const task = await http.post<GoogleTask>(tasksUrl(listId), { title });
    return {
      issueId: toCompoundId(listId, task.id),
      issueData: mapToIssue(task, listId),
    };
  },

  async deleteIssue(
    id: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<void> {
    const cfg = asConfig<GoogleTasksConfig>(config);
    const { listId, taskId } = parseCompoundId(id, getWriteListId(cfg));
    await http.delete(tasksUrl(listId, taskId));
  },

  deletedStates: [STATE_DELETED],
});
