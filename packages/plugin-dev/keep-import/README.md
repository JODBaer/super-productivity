# Google Keep import plugin

This bundled, one-time importer adds the Google Keep notes a user picks to a
Super Productivity project named “Google Keep”. It is additive: it never
replaces existing app data, never changes Keep, and is not a live Keep
integration (Google offers the Keep API only to Workspace admins).

## Data and privacy boundary

- The user picks a Google Takeout export (takeout.google.com → only “Keep”). It
  is read inside the iframe and never uploaded; the manifest declares no `http`
  permission.
- A Takeout `.zip` is read with a small in-repo reader (`src/parse/read-zip.ts`:
  central directory, stored and deflated entries, ZIP64) and the platform's
  `DecompressionStream`, so only the `Takeout/Keep/*.json` entries are loaded,
  never the images. When the download was unpacked, the `.json` files can be
  picked directly.

## Export format

Google does not document the JSON. `src/parse/from-keep.ts` reads the fields
every known converter relies on: `title`, `textContent`,
`listContent[{text, isChecked}]`, `labels[{name}]`,
`annotations[{title, url}]`, `attachments[]`, `isPinned`, `isArchived`,
`isTrashed`, `userEditedTimestampUsec`, `createdTimestampUsec`.

## Mapping

- note → task (title, or the first line when the note has none); text, links
  and the last-edited day → task notes
- checklist items → sub-tasks (checked → done)
- labels → tags (existing tags are reused by title; never the virtual Today tag)
- trashed notes and notes without text are skipped; images, drawings,
  recordings, colors and reminders are not imported (Keep reminders live in
  Google Tasks)

A later run adds to the same project; notes whose title is already a task
there are marked and not preselected.
