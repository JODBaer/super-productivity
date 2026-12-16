/**
 * Google Takeout writes one JSON file per Keep note (Takeout/Keep/<name>.json)
 * next to an HTML copy and the attachments. Google does not document the JSON;
 * the fields read here are the ones every known converter relies on:
 * title, textContent, listContent[{text, isChecked}], labels[{name}],
 * annotations[{source, title, url}], attachments[], isPinned, isArchived,
 * isTrashed, userEditedTimestampUsec, createdTimestampUsec.
 */

export interface KeepChecklistItem {
  text: string;
  isChecked: boolean;
}

export interface KeepLink {
  title: string;
  url: string;
}

export interface KeepNote {
  /** file name without folder and `.json`; unique within one export */
  extId: string;
  /** the note's own title, or its first line when it has none */
  title: string;
  /** true when the title was taken from the first line of the text */
  isTitleDerived: boolean;
  text: string;
  checklist: KeepChecklistItem[];
  labels: string[];
  links: KeepLink[];
  isPinned: boolean;
  isArchived: boolean;
  /** unix ms of the last edit, or of creation when no edit time is present */
  editedAt: number | null;
  attachmentCount: number;
}

export interface KeepImportModel {
  /** pinned first, then most recently edited first */
  notes: KeepNote[];
  /** notes in Keep's trash, never imported */
  skippedTrashedCount: number;
  /** notes without any text, e.g. only an image or a drawing */
  skippedEmptyCount: number;
}

export interface KeepFile {
  name: string;
  text: string;
}

/** Longer titles are cut at a word boundary; the full text stays in the notes. */
export const MAX_TITLE_LENGTH = 150;

interface RawKeepNote {
  title?: unknown;
  textContent?: unknown;
  listContent?: unknown;
  labels?: unknown;
  annotations?: unknown;
  attachments?: unknown;
  isPinned?: unknown;
  isArchived?: unknown;
  isTrashed?: unknown;
  userEditedTimestampUsec?: unknown;
  createdTimestampUsec?: unknown;
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

const arr = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter((v): v is Record<string, unknown> => !!v && typeof v === 'object')
    : [];

const usecToMs = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n / 1000) : null;
};

const baseName = (path: string): string =>
  path
    .split(/[\\/]/)
    .pop()!
    .replace(/\.json$/i, '');

export const shortenTitle = (line: string): string => {
  const clean = line.replace(/\s+/g, ' ').trim();
  if (clean.length <= MAX_TITLE_LENGTH) {
    return clean;
  }
  const cut = clean.slice(0, MAX_TITLE_LENGTH);
  const space = cut.lastIndexOf(' ');
  return `${(space > MAX_TITLE_LENGTH / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
};

/** A Keep note JSON has at least one content field and an edit timestamp. */
const isKeepNote = (raw: unknown): raw is RawKeepNote =>
  !!raw &&
  typeof raw === 'object' &&
  !Array.isArray(raw) &&
  ('userEditedTimestampUsec' in raw || 'createdTimestampUsec' in raw) &&
  ('textContent' in raw || 'listContent' in raw || 'title' in raw);

const toNote = (extId: string, raw: RawKeepNote, untitled: string): KeepNote => {
  const text = str(raw.textContent).replace(/\r\n/g, '\n').trim();
  const checklist = arr(raw.listContent)
    .map((item) => ({ text: str(item.text).trim(), isChecked: item.isChecked === true }))
    .filter((item) => !!item.text);
  const ownTitle = str(raw.title).trim();
  const firstLine =
    text.split('\n').find((line) => line.trim()) || checklist[0]?.text || '';
  const title = shortenTitle(ownTitle || firstLine) || untitled;
  const labels = [
    ...new Set(
      arr(raw.labels)
        .map((l) => str(l.name).trim())
        .filter(Boolean),
    ),
  ];
  const links = arr(raw.annotations)
    .filter((a) => /^https?:\/\//i.test(str(a.url)))
    .map((a) => ({ title: str(a.title).trim(), url: str(a.url) }));
  return {
    extId,
    title,
    isTitleDerived: !ownTitle,
    text,
    checklist,
    labels,
    links,
    isPinned: raw.isPinned === true,
    isArchived: raw.isArchived === true,
    editedAt: usecToMs(raw.userEditedTimestampUsec) ?? usecToMs(raw.createdTimestampUsec),
    attachmentCount: arr(raw.attachments).length,
  };
};

/**
 * Parses the JSON files of a Takeout export. Returns null when none of them is
 * a Keep note (wrong file chosen). Other JSON files in the export are ignored.
 */
export const parseKeepFiles = (
  files: KeepFile[],
  untitled: string,
): KeepImportModel | null => {
  const notes: KeepNote[] = [];
  let skippedTrashedCount = 0;
  let skippedEmptyCount = 0;
  let isAnyKeepNote = false;
  for (const file of files) {
    let raw: unknown;
    try {
      raw = JSON.parse(file.text);
    } catch {
      continue;
    }
    if (!isKeepNote(raw)) {
      continue;
    }
    isAnyKeepNote = true;
    if (raw.isTrashed === true) {
      skippedTrashedCount++;
      continue;
    }
    const note = toNote(baseName(file.name), raw, untitled);
    if (!note.text && !note.checklist.length && note.isTitleDerived) {
      skippedEmptyCount++;
      continue;
    }
    notes.push(note);
  }
  if (!isAnyKeepNote) {
    return null;
  }
  notes.sort(
    (a, b) =>
      Number(b.isPinned) - Number(a.isPinned) || (b.editedAt ?? 0) - (a.editedAt ?? 0),
  );
  return { notes, skippedTrashedCount, skippedEmptyCount };
};
