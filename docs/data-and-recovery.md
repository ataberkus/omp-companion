# Data, migration and turn recovery

## Upgrade and rollback

1. Quit the desktop app and stop any source companion using the same data folder. Copy the entire folder somewhere private. It defaults to `~/.omp-web`. Keep a separate backup of projects and the engines' own history directories.
2. Start 2.0. The initial migration records a pending entry for each 1.x transcript. The workspace opens before all the messages have been imported. You can use the panel while progress advances. Selecting a pending session imports that one on demand.
3. Check **Tools → Disk space**. Allow room for the original files, database, search index, temporary writes and turn snapshots. Keep the whole folder together when moving a workspace.

`workspace.sqlite` stores workspace metadata and ordered message rows, with a versioned schema and transactional writes. SQLite also uses `-wal` and `-shm` files. A separate SQLite transaction on `workspace.lock` excludes other 2.x writers, even if they use different ports. Do not remove a live lock or copy only the main database while a companion is running.

Each import commits its messages and completion state together. Interrupted imports resume after restart. An invalid transcript gets a warning in its own session. The importer leaves the original in place and attempts to save a separate `.damaged` copy. Sessions that may have been truncated at the old 600-message limit are checked against the engine's transcript. For OMP trees, the importer follows the active leaf and its parents, excluding abandoned replies. An incomplete or cyclic parent chain leaves the saved panel transcript in place. Older messages are prepended when a matching position can be established. If evidence is missing, the panel reports incomplete history.

**Moving a migrated workspace.** Let the background import finish in the original location and quit before copying. The companion records a digest of the original workspace file and the names and contents of its legacy JSON transcripts. On the first open after a move, changed file identities trigger a content check. A matching copy keeps all 2.x rows and records the new identities. Normal opens and saves use the quick identity check. If a backup predates this verification record, open its original workspace with the current version and allow migration to finish before making a new copy. Unverified or divergent copies stay closed.

**Returning to 1.x** opens the original `workspace.json` and `transcripts/` files. New messages in SQLite will not appear in 1.x. A 1.x binary cannot be made to respect a lock added in 2.0. It cannot update the SQLite workspace, but it can still change its own old files. Version 2 checks for replacement of the legacy workspace and changes to the transcript directory at open and before saving. It refuses to continue when it detects divergence. This detects the old companion's atomic writes, not arbitrary in-place edits.

If this happens, stop both versions and back up the complete folder, including any WAL files, before recovery. Keep the 2.x workspace intact. Restore the last consistent pre-rollback backup to a separate directory, or import the 1.x files into a separate, empty data folder using `OMP_WEB_DATA_DIR`. Inspect both histories before choosing one. There is no automatic two-way merge. Removing the SQLite files would discard the 2.x changes.

## Restore files from a turn

Open a session and choose **⋯ → Folder and git → Undo or redo file changes**. On iOS open the turn history from the changes inspector. Select one file or the full turn. Check the time, paths and exclusions before confirming.

- The companion captures regular files before a panel prompt and again when the turn ends. Steers belong to the running turn. A separate idle shell command gets its own snapshot. Files written by subprocesses during the turn are included.
- Git projects use tracked and non-ignored untracked files. The companion reads the working tree and leaves the index, stash, branches and commits alone. Ordinary folders use the local ignore rules. The dialog lists ignored and skipped paths, sometimes grouped by directory. The companion skips symlinks, special files, Git metadata and its own data directory. Unreadable files or a full disk can prevent a complete capture.
- A prompt waits three seconds at most for its capture. A folder that takes longer, or has over 50,000 files or 1 GiB, is not captured: the prompt goes out with a warning, and turns there have no undo for the next ten minutes. Your home folder is never captured.
- A turn includes concurrent edits made inside that folder during the capture interval. The companion flags overlaps it observes between panel sessions. Edits made by external programs during the turn cannot always be distinguished from the agent's work.
- Undo compares the current file with the saved end of the turn. Redo compares it with the beginning. An unexpected file or changed content requires another confirmation bound to the observed file states. If the path now traverses a link, resolve it manually. Confirming a conflict replaces the external change. Save your own copy first if you want to keep it.
- Undo restores contents and basic file modes. It cannot reverse external effects such as a deployment, a database operation, a change outside the session folder or a Git commit. File restoration runs one file at a time. If interrupted, refresh the history before continuing.
- Unchanged copies are discarded after the turn. Retained versions live under `turns/`. Deleting a conversation removes its turn history. Protect this directory like the project itself.

## Message search

Use **Search messages** by the sidebar filter to search panel sessions and the engine histories listed in the sidebar. Progress includes unfinished work and damaged records. Open a result for a window around the matching message. Move forward or backward, then return to the latest messages for live updates. SQLite FTS5 accelerates substring search where available. Short queries and installations without its trigram tokenizer use the text index.

Full Codex indexing streams the rollout from the beginning. It stores byte offsets for each message and its tool result. Opening a match uses those offsets and checks that the file still matches the index. The search index is local and contains message text. **Delete conversation** removes indexed messages and prevents a concurrent history scan from adding a deleted source again. Old backups and the untouched 1.x files may still contain that conversation.
