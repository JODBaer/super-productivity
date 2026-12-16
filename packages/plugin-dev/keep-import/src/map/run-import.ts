import { BatchOperation, PluginAPI, Task } from '@super-productivity/plugin-api';
import { ImportPlan, KEEP_PROJECT_TITLE } from './plan-import';

/** SP's virtual Today tag — must never land in task.tagIds (sync rule #5). */
const TODAY_TAG_ID = 'TODAY';

export interface ImportProgress {
  phase: 'tasks' | 'tags';
  current: number;
  total: number;
}

export interface ImportResult {
  projectId: string | null;
  projectTitle: string;
  plannedTaskCount: number;
  plannedSubTaskCount: number;
  /** counted from re-read state — the batch API is fire-and-forget */
  landedTaskCount: number;
  landedSubTaskCount: number;
  createdTagTitles: string[];
  errorMessage: string | null;
  /** the post-import recount failed; landed counts are unknown, not zero */
  isCountUnverified: boolean;
}

export type ImportApi = Pick<
  PluginAPI,
  | 'getAllTags'
  | 'addTag'
  | 'getAllProjects'
  | 'addProject'
  | 'batchUpdateForProject'
  | 'updateTask'
  | 'getTasks'
>;

/** The existing "Google Keep" project, so notes picked in several rounds stay together. */
export const findKeepProjectId = async (api: Pick<PluginAPI, 'getAllProjects'>) =>
  (await api.getAllProjects()).find(
    (p) => p.title.trim().toLowerCase() === KEEP_PROJECT_TITLE.toLowerCase(),
  )?.id ?? null;

const ensureTags = async (
  api: ImportApi,
  tagTitles: string[],
  createdTagTitles: string[],
): Promise<Map<string, string>> => {
  const tagIdByTitle = new Map<string, string>();
  for (const tag of await api.getAllTags()) {
    // never map a label onto the virtual Today tag
    if (tag.id !== TODAY_TAG_ID) {
      tagIdByTitle.set(tag.title.toLowerCase(), tag.id);
    }
  }
  for (const title of tagTitles) {
    const key = title.toLowerCase();
    if (!tagIdByTitle.has(key)) {
      tagIdByTitle.set(key, await api.addTag({ title }));
      createdTagTitles.push(title);
    }
  }
  return tagIdByTitle;
};

/**
 * The bridge builds its temp-ID map PER CALL — a chunk sent in a later call
 * cannot resolve a `temp-` parent created by an earlier call. Rewrite every
 * already-known temp parent to its real ID before sending.
 */
const resolveKnownParents = (
  chunk: BatchOperation[],
  idByTempId: Record<string, string>,
): BatchOperation[] =>
  chunk.map((op) =>
    op.type === 'create' && op.data.parentId && idByTempId[op.data.parentId]
      ? { ...op, data: { ...op.data, parentId: idByTempId[op.data.parentId] } }
      : op,
  );

const countInProject = async (
  api: ImportApi,
  projectId: string,
): Promise<{ roots: number; subs: number }> => {
  const counts = { roots: 0, subs: 0 };
  for (const task of await api.getTasks()) {
    if (task.projectId === projectId) {
      counts[task.parentId ? 'subs' : 'roots']++;
    }
  }
  return counts;
};

/**
 * Adds the planned tasks to the "Google Keep" project (created when missing)
 * and counts what landed by re-reading state (`batchUpdateForProject` always
 * reports success and silently skips invalid operations).
 */
export const runImport = async (
  api: ImportApi,
  plan: ImportPlan,
  onProgress: (progress: ImportProgress) => void,
): Promise<ImportResult> => {
  const result: ImportResult = {
    projectId: null,
    projectTitle: KEEP_PROJECT_TITLE,
    plannedTaskCount: plan.noteCount,
    plannedSubTaskCount: plan.subTaskCount,
    landedTaskCount: 0,
    landedSubTaskCount: 0,
    createdTagTitles: [],
    errorMessage: null,
    isCountUnverified: false,
  };
  let before = { roots: 0, subs: 0 };

  try {
    const tagIdByTitle = await ensureTags(api, plan.tagTitles, result.createdTagTitles);
    const existingId = await findKeepProjectId(api);
    if (existingId) {
      before = await countInProject(api, existingId);
    }
    const projectId = existingId ?? (await api.addProject({ title: KEEP_PROJECT_TITLE }));
    result.projectId = projectId;

    const idByTempId: Record<string, string> = {};
    for (let i = 0; i < plan.batchChunks.length; i++) {
      onProgress({ phase: 'tasks', current: i + 1, total: plan.batchChunks.length });
      // sequential awaits: one dispatched action per tick (sync rule #6)
      const res = await api.batchUpdateForProject({
        projectId,
        operations: resolveKnownParents(plan.batchChunks[i], idByTempId),
      });
      Object.assign(idByTempId, res.createdTaskIds);
    }

    for (let i = 0; i < plan.tagFollowUps.length; i++) {
      onProgress({ phase: 'tags', current: i + 1, total: plan.tagFollowUps.length });
      const followUp = plan.tagFollowUps[i];
      const taskId = idByTempId[followUp.tempId];
      const tagIds = followUp.tagTitles
        .map((title) => tagIdByTitle.get(title.toLowerCase()))
        .filter((id): id is string => !!id);
      if (taskId && tagIds.length) {
        await api.updateTask(taskId, { tagIds } as Partial<Task>);
      }
    }
  } catch (e) {
    result.errorMessage = e instanceof Error ? e.message : String(e);
  }

  if (result.projectId) {
    // a failed recount must not mask a successful import (or the real error)
    try {
      const after = await countInProject(api, result.projectId);
      result.landedTaskCount = after.roots - before.roots;
      result.landedSubTaskCount = after.subs - before.subs;
    } catch {
      result.isCountUnverified = true;
    }
  }
  return result;
};
