# Message extras

A web-only plugin that redraws parts of the timeline and the diff panel. Each finished assistant
message gets a word count under it, an expanded command shows as a plain terminal block with its
output, and the diff panel gets a line with the number of files and lines changed above Ciel's own
diffs. Other kinds of agent steps keep Ciel's own drawing.

Build `web.js` with `vp build --config examples/message-extras/vite.config.ts` from `packages/plugin-sdk`,
then install the folder by dragging it onto **Settings → Plugins**, or with **Add plugin → Choose
folder**.

It replaces the `message.assistant`, `timeline.item` and `diff.view` parts and places Ciel's `original` drawing
where it wants to keep it.
