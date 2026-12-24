# GitHub reply snooze

Adds 2 items to a thread's actions menu:

- **Snooze until a GitHub reply** wakes the thread when someone else comments on, reviews, or
  replies in a review thread of one of its linked GitHub pull requests.
- **Snooze until changes are requested** wakes it only for a review that requests changes on one
  of its linked open pull requests.

The thread is snoozed with no end time and shows an "Awaiting reply" or "Awaiting review" badge.
The server half checks GitHub every 2 minutes. On a new reply it adds a note with the reply and a
link to it, and the thread comes back the way a timed snooze does, marked as woken. No agent turn
starts. Your own comments, edits, reactions, CI and merge state never wake it.

Waking the thread, a different snooze, settling, archiving, or sending a message ends the wait. A
rate limit pauses the checks. After 3 failed reads in a row, or when GitHub signs in as a different
account, the thread wakes with a note that says why.

It reads GitHub with the token in its settings, or else with the GitHub CLI's sign-in on the
machine. The menu items show only for threads on the machine the app runs on, because a web half
only loads from there.

Build `web.js` with `vp build --config examples/github-reply-snooze/vite.config.ts` from
`packages/plugin-sdk`, then install the folder by dragging it onto **Settings → Plugins**, or with
**Add plugin → Choose folder**.

It uses `threads.addMenuItem`, `threads.setBadge`, `rpc.invoke`, `rpc.subscribe` and `toast` on
the web side, and `rpc.register`, `rpc.publish`, `storage`, `schedule.every`, `events.stored`,
`threads.read`, `threads.snooze`, `threads.notify` and `settings` on the server side.
