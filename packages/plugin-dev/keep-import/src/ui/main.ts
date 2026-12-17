import { PluginAPI as PluginApiType } from '@super-productivity/plugin-api';
import { KeepFile, KeepImportModel, KeepNote, parseKeepFiles } from '../parse/from-keep';
import { fileToZipSource, listZipEntries } from '../parse/read-zip';
import { KEEP_PROJECT_TITLE, planImport } from '../map/plan-import';
import { findKeepProjectId, ImportResult, runImport } from '../map/run-import';
import { loadTranslations, t } from './i18n';

declare global {
  interface Window {
    PluginAPI: PluginApiType;
  }
}

const api = (): PluginApiType => window.PluginAPI;

const SNIPPET_LENGTH = 120;

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { text?: string } = {},
  children: (HTMLElement | string)[] = [],
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  const { text, ...rest } = props;
  Object.assign(node, rest);
  if (text !== undefined) {
    node.textContent = text;
  }
  for (const child of children) {
    node.append(child);
  }
  return node;
};

const render = (...children: HTMLElement[]): void => {
  (document.getElementById('app') as HTMLElement).replaceChildren(...children);
};

// ---------------------------------------------------------------------------
// Step 1 — export file selection
// ---------------------------------------------------------------------------

const isZip = async (file: File): Promise<boolean> => {
  if (/\.zip$/i.test(file.name)) {
    return true;
  }
  const magic = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  return magic[0] === 0x50 && magic[1] === 0x4b;
};

/** The note JSON files of a Takeout zip (Takeout/Keep/*.json) or of picked files. */
const readKeepFiles = async (files: File[]): Promise<KeepFile[]> => {
  const result: KeepFile[] = [];
  for (const file of files) {
    if (await isZip(file)) {
      const entries = (await listZipEntries(fileToZipSource(file))) || [];
      const jsonEntries = entries.filter((e) => /\.json$/i.test(e.name));
      const keepEntries = jsonEntries.filter((e) => /(^|\/)Keep\//.test(e.name));
      for (const entry of keepEntries.length ? keepEntries : jsonEntries) {
        result.push({ name: entry.name, text: await entry.readText() });
      }
    } else if (/\.json$/i.test(file.name)) {
      result.push({ name: file.name, text: await file.text() });
    }
  }
  return result;
};

const renderFileStep = (errorMsg?: string): void => {
  const fileInputId = 'keep-export-file';
  const fileInput = el('input', {
    id: fileInputId,
    type: 'file',
    multiple: true,
    accept: '.zip,.json,application/zip,application/json',
  });
  const loadBtn = el('button', { text: t('BUTTON.LOAD_PREVIEW') });
  const errorLine = errorMsg
    ? [el('p', { className: 'callout callout--danger', role: 'alert', text: errorMsg })]
    : [];

  const submit = async (): Promise<void> => {
    const files = Array.from(fileInput.files || []);
    if (!files.length) {
      renderFileStep(t('FILE.REQUIRED'));
      return;
    }
    render(
      el('h1', { text: t('TITLE.IMPORT') }),
      el('p', { text: t('FILE.LOADING'), role: 'status', ariaLive: 'polite' }),
    );
    try {
      const model = parseKeepFiles(await readKeepFiles(files), t('PARSE.UNTITLED_NOTE'));
      if (!model) {
        renderFileStep(t('FILE.NOT_KEEP'));
        return;
      }
      if (!model.notes.length) {
        renderFileStep(t('FILE.NO_NOTES'));
        return;
      }
      const projectId = await findKeepProjectId(api());
      const importedTitles = new Set(
        projectId
          ? (await api().getTasks())
              .filter((task) => task.projectId === projectId && !task.parentId)
              .map((task) => task.title)
          : [],
      );
      renderPreviewStep(model, !!projectId, importedTitles);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      renderFileStep(t('ERROR.LOAD_FAILED', { error: msg }));
    }
  };
  loadBtn.addEventListener('click', () => void submit());

  render(
    el('h1', { text: t('TITLE.IMPORT') }),
    el('p', { text: t('FILE.INTRO') }),
    ...errorLine,
    el('label', { htmlFor: fileInputId, text: t('FILE.LABEL') }),
    fileInput,
    el('p', { className: 'text-muted text-sm', text: t('FILE.HELP') }),
    el('div', { className: 'actions' }, [loadBtn]),
  );
};

// ---------------------------------------------------------------------------
// Step 2 — pick the notes
// ---------------------------------------------------------------------------

const noteSnippet = (note: KeepNote): string => {
  const body = note.isTitleDerived
    ? note.text.split('\n').slice(1).join(' ')
    : note.text.replace(/\n/g, ' ');
  const source = body.trim() || note.checklist.map((i) => i.text).join(', ');
  return source.length > SNIPPET_LENGTH
    ? `${source.slice(0, SNIPPET_LENGTH).trimEnd()}…`
    : source;
};

const noteMeta = (note: KeepNote, isImported: boolean): string =>
  [
    ...(note.isPinned ? [t('PREVIEW.PINNED')] : []),
    ...(note.isArchived ? [t('PREVIEW.ARCHIVED')] : []),
    ...(isImported
      ? [t('PREVIEW.ALREADY_IMPORTED', { project: KEEP_PROJECT_TITLE })]
      : []),
    ...note.labels,
    ...(note.checklist.length
      ? [t('PREVIEW.CHECKLIST', { count: note.checklist.length })]
      : []),
    ...(note.editedAt ? [new Date(note.editedAt).toLocaleDateString()] : []),
  ].join(' · ');

const renderPreviewStep = (
  model: KeepImportModel,
  hasProject: boolean,
  importedTitles: ReadonlySet<string>,
): void => {
  const rows = model.notes.map((note) => {
    const isImported = importedTitles.has(note.title);
    const checkbox = el('input', {
      type: 'checkbox',
      checked: note.isPinned && !note.isArchived && !isImported,
    });
    const searchText = [
      note.title,
      note.text,
      ...note.labels,
      ...note.checklist.map((i) => i.text),
    ]
      .join('\n')
      .toLowerCase();
    const snippet = noteSnippet(note);
    const row = el('label', { className: 'note' }, [
      checkbox,
      el('span', {}, [
        el('strong', { text: note.title }),
        el('span', {
          className: isImported ? 'meta warn' : 'meta text-muted text-sm',
          text: noteMeta(note, isImported),
        }),
        ...(snippet ? [el('span', { className: 'meta text-sm', text: snippet })] : []),
      ]),
    ]);
    return { note, checkbox, row, searchText };
  });

  const archivedCount = model.notes.filter((n) => n.isArchived).length;
  const searchInput = el('input', { type: 'search', placeholder: t('PREVIEW.SEARCH') });
  searchInput.setAttribute('aria-label', t('PREVIEW.SEARCH'));
  const archivedBox = el('input', { type: 'checkbox' });
  const counter = el('p', { role: 'status', ariaLive: 'polite' });
  const lossList = el('ul');
  const importBtn = el('button', { className: 'btn-primary' });

  const selectedNotes = (): KeepNote[] =>
    rows.filter((r) => r.checkbox.checked).map((r) => r.note);

  const refresh = (): void => {
    const term = searchInput.value.trim().toLowerCase();
    for (const r of rows) {
      r.row.hidden =
        (!archivedBox.checked && r.note.isArchived && !r.checkbox.checked) ||
        (!!term && !r.searchText.includes(term));
    }
    const selected = selectedNotes();
    counter.textContent = t('PREVIEW.SELECTED', {
      selected: selected.length,
      total: rows.length,
    });
    importBtn.textContent = t('BUTTON.IMPORT', { count: selected.length });
    const attachments = selected.reduce((n, note) => n + note.attachmentCount, 0);
    const losses = [
      ...(attachments ? [t('LOSS.ATTACHMENTS', { count: attachments })] : []),
      ...(model.skippedTrashedCount
        ? [t('LOSS.TRASHED', { count: model.skippedTrashedCount })]
        : []),
      ...(model.skippedEmptyCount
        ? [t('LOSS.EMPTY', { count: model.skippedEmptyCount })]
        : []),
      t('LOSS.NOT_IN_EXPORT'),
    ];
    lossList.replaceChildren(...losses.map((text) => el('li', { text })));
  };

  for (const r of rows) {
    r.checkbox.addEventListener('change', refresh);
  }
  searchInput.addEventListener('input', refresh);
  archivedBox.addEventListener('change', refresh);

  const selectShownBtn = el('button', { text: t('BUTTON.SELECT_SHOWN') });
  selectShownBtn.addEventListener('click', () => {
    rows.filter((r) => !r.row.hidden).forEach((r) => (r.checkbox.checked = true));
    refresh();
  });
  const selectNoneBtn = el('button', { text: t('BUTTON.SELECT_NONE') });
  selectNoneBtn.addEventListener('click', () => {
    rows.forEach((r) => (r.checkbox.checked = false));
    refresh();
  });
  const backBtn = el('button', { text: t('BUTTON.BACK') });
  backBtn.addEventListener('click', () => renderFileStep());
  importBtn.addEventListener('click', () => {
    const selected = selectedNotes();
    if (!selected.length) {
      api().showSnack({ msg: t('PREVIEW.SELECT_NOTE'), type: 'WARNING' });
      return;
    }
    const plan = planImport(selected, {
      footer: (date) => t('PARSE.FOOTER', { date }),
    });
    void executeImport(plan);
  });

  refresh();
  render(
    el('h1', { text: t('TITLE.PREVIEW') }),
    el('p', { text: t('PREVIEW.INTRO') }),
    el('p', {
      className: 'text-muted text-sm',
      text: t(hasProject ? 'PREVIEW.TARGET_EXISTING' : 'PREVIEW.TARGET_NEW', {
        project: KEEP_PROJECT_TITLE,
      }),
    }),
    searchInput,
    ...(archivedCount
      ? [
          el('label', {}, [
            archivedBox,
            ` ${t('PREVIEW.SHOW_ARCHIVED', { count: archivedCount })}`,
          ]),
        ]
      : []),
    el('div', { className: 'actions' }, [selectShownBtn, selectNoneBtn]),
    counter,
    el(
      'div',
      { className: 'notes' },
      rows.map((r) => r.row),
    ),
    el('h2', { text: t('PREVIEW.LOSS_HEADING') }),
    lossList,
    el('div', { className: 'actions' }, [importBtn, backBtn]),
  );
};

// ---------------------------------------------------------------------------
// Step 3 + 4 — import progress and summary
// ---------------------------------------------------------------------------

const executeImport = async (plan: ReturnType<typeof planImport>): Promise<void> => {
  const progressLine = el('p', {
    text: t('IMPORT.STARTING'),
    role: 'status',
    ariaLive: 'polite',
  });
  render(el('h1', { text: t('TITLE.IMPORTING') }), progressLine);
  const result = await runImport(api(), plan, (progress) => {
    progressLine.textContent = t(
      progress.phase === 'tasks' ? 'IMPORT.PHASE_TASKS' : 'IMPORT.PHASE_TAGS',
      { current: progress.current, total: progress.total },
    );
  });
  renderSummaryStep(result);
};

const renderSummaryStep = (result: ImportResult): void => {
  const isShortfall =
    !result.isCountUnverified &&
    (result.landedTaskCount < result.plannedTaskCount ||
      result.landedSubTaskCount < result.plannedSubTaskCount);
  const parts: HTMLElement[] = [
    el('h1', {
      text: t(result.errorMessage ? 'TITLE.INCOMPLETE' : 'TITLE.FINISHED'),
    }),
    el('p', {
      className: isShortfall ? 'warn' : '',
      text:
        t('SUMMARY.RESULT', {
          landedTasks: result.landedTaskCount,
          plannedTasks: result.plannedTaskCount,
          landedSubTasks: result.landedSubTaskCount,
          plannedSubTasks: result.plannedSubTaskCount,
          project: result.projectTitle,
        }) + (isShortfall ? ` ${t('SUMMARY.SHORTFALL')}` : ''),
    }),
  ];
  if (result.isCountUnverified) {
    parts.push(
      el('p', {
        className: 'callout callout--warning',
        role: 'status',
        text: t('SUMMARY.UNVERIFIED'),
      }),
    );
  }
  if (result.createdTagTitles.length) {
    parts.push(
      el('p', {
        text: t('SUMMARY.CREATED_TAGS', { tags: result.createdTagTitles.join(', ') }),
      }),
    );
  }
  if (result.errorMessage) {
    parts.push(
      el('p', {
        className: 'callout callout--danger',
        role: 'alert',
        text: t('ERROR.IMPORT_FAILED', {
          error: result.errorMessage,
          project: result.projectTitle,
        }),
      }),
    );
  } else {
    api().showSnack({ msg: t('SUMMARY.SNACK_FINISHED'), type: 'SUCCESS' });
  }
  parts.push(el('p', { className: 'text-muted text-sm', text: t('SUMMARY.UNDO') }));

  const projectId = result.projectId;
  if (projectId && api().openProject) {
    const openBtn = el('button', {
      className: 'btn-primary',
      text: t('SUMMARY.OPEN_PROJECT', { title: result.projectTitle }),
    });
    openBtn.addEventListener('click', () => {
      api()
        .openProject?.(projectId)
        .catch((e: unknown) =>
          api().showSnack({
            msg: e instanceof Error ? e.message : String(e),
            type: 'ERROR',
          }),
        );
    });
    parts.push(el('p', {}, [openBtn]));
  }
  render(...parts);
};

// The host injects the PluginAPI bridge script at the end of <body>; wait for
// DOM readiness so it is guaranteed to be defined before first use.
const start = async (): Promise<void> => {
  await loadTranslations(api());
  renderFileStep();
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void start());
} else {
  void start();
}
