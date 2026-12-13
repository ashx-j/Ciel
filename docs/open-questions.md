# Open questions

Each item is Ash's decision. The recommendation is the agent's and is not approved. When Ash decides, move the answer into the doc that owns it and delete the item here.

## Keep the UI's requests to hosts other than the Ciel server?

The UI copied from T3 Code makes no request to T3's hosts, its sign-in provider, its analytics or its release feed. It still loads some things from other hosts, as T3 Code does:

- Images and video in Markdown and pull request avatars load from their own hosts when they show.
- Electron downloads spellcheck dictionaries from Google's CDN on Windows and Linux.
- Theme search queries Open VSX as you type.

Recommendation: keep the Markdown media, the avatars and theme search, which only load content the user or agent put in front of them, and turn off the spellcheck download if Ash does not use it. Until Ash decides, the UI behaves as T3 Code.

## Fix the open low findings from the reviews?

The reviews found no open high or medium problems. These low findings are open, so that no unreviewed code landed after the last review.

These are all from the reviews of the Windows link fallback. An earlier pull request fixed 5 others, and its first fixes for the first 2 below lost files, so they were reverted.

- Cleanup checks that a task folder's file is a hard link of the project's file and then removes it. An editor that saves the file by rename between the 2 steps loses that save.
- When adding a repository fails below a linked folder, the folder stays a real folder and its link does not come back. Upstream has the same gap. A failure while the folder is opened, such as a file that cannot be linked, or while the repository's branches are listed, also skips the rollback for a link at the repository's own path.
- Cleanup checks that a task folder holds only links before it removes them. A file that the thread or an editor writes between that check and the removal keeps the folder, but the links removed before it reached that file are gone, and only a task folder that is gone gets its links again.
- The same-file check refuses a project path that is a symlink, but only its last part. If a folder above the project's file is replaced by a symlink into another task folder, the check still matches. Comparing the real path with the path would break a project reached through a symlinked folder.
- Node creates a junction to a network share without a check, and nobody has tried whether Windows follows it. A worktrees folder on a FAT drive cannot hold a junction, and the thread then fails with the junction's error.
- A file that is left out of a task folder is named only in the server log. Neither the user nor the agent is told.
- Git may print the 8.3 short name of a folder where Node prints the long one. Storage cleanup would then keep a worktree it could remove. The PC's temp path has no short names, so this is untested.
- ReFS, which Dev Drive uses, does not guarantee unique 64-bit file IDs, so the same-file check could match 2 different files there.

Recommendation: leave them until the Windows test on the PC runs. Most need Windows to reproduce, and the first 2 have no fix yet that cannot lose a file.
