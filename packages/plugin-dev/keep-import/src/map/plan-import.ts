import { BatchOperation } from '@super-productivity/plugin-api';
import { KeepNote } from '../parse/from-keep';

/**
 * Batch chunk size. Must stay ≤ the host's MAX_BATCH_OPERATIONS_SIZE (50):
 * the plugin chunks its own `batchUpdateForProject` calls and awaits each one,
 * so every call is a single dispatched action in its own tick (sync rule #6).
 */
export const BATCH_CHUNK_SIZE = 50;

/** All notes land in one project; an existing one of this name is reused. */
export const KEEP_PROJECT_TITLE = 'Google Keep';

/** Temp IDs MUST be `temp-`-prefixed — the batch reducer only resolves parent
 * references with this prefix; anything else orphans (= deletes) sub-tasks. */
const tempId = (id: string): string => `temp-${id}`;

export interface NoteStrings {
  /** footer line, e.g. "From Google Keep, last edited 2021-03-04" */
  footer: (date: string) => string;
}

export interface TagFollowUp {
  tempId: string;
  /** resolved to tag IDs at run time (existing tags are reused by title) */
  tagTitles: string[];
}

export interface ImportPlan {
  noteCount: number;
  subTaskCount: number;
  batchChunks: BatchOperation[][];
  tagFollowUps: TagFollowUp[];
  tagTitles: string[];
}

const toDay = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * The task notes: the note text (unless it is only the title), the note's
 * links, and when it was last edited, so old thoughts keep their context.
 */
export const buildTaskNotes = (note: KeepNote, strings: NoteStrings): string => {
  const parts: string[] = [];
  if (note.text && note.text !== note.title) {
    parts.push(note.text);
  }
  if (note.links.length) {
    parts.push(note.links.map((l) => `- [${l.title || l.url}](${l.url})`).join('\n'));
  }
  if (note.editedAt) {
    parts.push(`_${strings.footer(toDay(note.editedAt))}_`);
  }
  return parts.join('\n\n');
};

/**
 * Selected notes → executable plan. Pure; unit-tested. Every note becomes one
 * task; checklist items become its sub-tasks (checked ones done); labels
 * become tags. Operations are ordered parent-before-child.
 */
export const planImport = (notes: KeepNote[], strings: NoteStrings): ImportPlan => {
  const operations: BatchOperation[] = [];
  const tagFollowUps: TagFollowUp[] = [];
  const tagTitles = new Map<string, string>();
  let subTaskCount = 0;

  notes.forEach((note, i) => {
    const parentTempId = tempId(`n${i}`);
    operations.push({
      type: 'create',
      tempId: parentTempId,
      data: {
        title: note.title,
        notes: buildTaskNotes(note, strings) || undefined,
      },
    });
    note.checklist.forEach((item, j) => {
      subTaskCount++;
      operations.push({
        type: 'create',
        tempId: tempId(`n${i}-${j}`),
        data: {
          title: item.text,
          isDone: item.isChecked || undefined,
          parentId: parentTempId,
        },
      });
    });
    if (note.labels.length) {
      tagFollowUps.push({ tempId: parentTempId, tagTitles: note.labels });
      for (const label of note.labels) {
        if (!tagTitles.has(label.toLowerCase())) {
          tagTitles.set(label.toLowerCase(), label);
        }
      }
    }
  });

  const batchChunks: BatchOperation[][] = [];
  for (let i = 0; i < operations.length; i += BATCH_CHUNK_SIZE) {
    batchChunks.push(operations.slice(i, i + BATCH_CHUNK_SIZE));
  }
  return {
    noteCount: notes.length,
    subTaskCount,
    batchChunks,
    tagFollowUps,
    tagTitles: [...tagTitles.values()],
  };
};
