import { Button, Input } from "@ciel/plugin-sdk/ui";
import { defineWebPlugin } from "@ciel/plugin-sdk/web";
import { useState, useSyncExternalStore } from "react";

interface Note {
  readonly id: string;
  readonly text: string;
  readonly at: string;
}

const css = `
.quick-notes-list { display: flex; flex-direction: column; gap: 0.25rem; }
.quick-notes-item { display: flex; align-items: center; gap: 0.5rem; font-size: 0.8125rem; }
.quick-notes-item span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.quick-notes-sidebar { padding-inline: 0.5rem; font-size: 0.75rem; }
.quick-notes-page { display: flex; max-width: 40rem; flex-direction: column; gap: 1rem; padding: 1.5rem; }
.quick-notes-form { display: flex; gap: 0.5rem; }
`;

export default defineWebPlugin({
  activate(api) {
    api.injectStyles(css);
    const asNotes = (value: unknown) => (Array.isArray(value) ? (value as Array<Note>) : []);
    // A read-only client, for one, is refused; say so instead of leaving the draft as it was.
    const showFailure = (error: unknown) =>
      api.toast({
        type: "error",
        title: "Quick notes couldn't save that",
        description: error instanceof Error ? error.message : String(error),
      });

    // One list for the sidebar, the page and the `@` items, following the server's channel from
    // the start. The channel stops when the plugin unloads.
    let notes: ReadonlyArray<Note> = [];
    const listeners = new Set<() => void>();
    const setNotes = (value: unknown) => {
      notes = asNotes(value);
      // Every note is also an `@` item that puts the note into the message.
      api.composer.setMentionItems(
        notes.map((note) => ({
          id: note.id,
          label: note.text.slice(0, 60),
          description: "Quick note",
          text: `(Note: ${note.text})`,
        })),
      );
      for (const listener of listeners) listener();
    };
    let heard = false;
    api.rpc.subscribe("notes", (value) => {
      heard = true;
      setNotes(value);
    });
    // The first read answers after the channel may already have sent a newer list.
    api.rpc.invoke("list").then(
      (value) => {
        if (!heard) setNotes(value);
      },
      (error: unknown) =>
        api.toast({
          type: "error",
          title: "Quick notes couldn't load the notes",
          description: error instanceof Error ? error.message : String(error),
        }),
    );
    const subscribe = (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    const useNotes = () => useSyncExternalStore(subscribe, () => notes);

    api.sidebar.addSection({
      id: "latest",
      title: "Quick notes",
      component: function LatestNotes() {
        const notes = useNotes();
        return (
          <div className="quick-notes-sidebar">
            {notes.slice(-3).map((note) => (
              <p key={note.id}>{note.text}</p>
            ))}
            <Button
              size="xs"
              variant="ghost"
              onClick={() => api.navigate(`/plugins/${api.id}/all`)}
            >
              {notes.length === 0 ? "Add a note" : `All notes (${notes.length})`}
            </Button>
          </div>
        );
      },
    });

    api.pages.register({
      name: "all",
      title: "Quick notes",
      component: function AllNotes() {
        const notes = useNotes();
        const [draft, setDraft] = useState("");
        return (
          <div className="quick-notes-page">
            <form
              className="quick-notes-form"
              onSubmit={(event) => {
                event.preventDefault();
                void api.rpc.invoke("add", { text: draft }).then(() => setDraft(""), showFailure);
              }}
            >
              <Input
                aria-label="New note"
                placeholder="Write a note"
                value={draft}
                onChange={(event) => setDraft(event.currentTarget.value)}
              />
              <Button type="submit">Add</Button>
            </form>
            <div className="quick-notes-list">
              {notes.toReversed().map((note) => (
                <div key={note.id} className="quick-notes-item">
                  <span>{note.text}</span>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      void api.rpc.invoke("remove", { id: note.id }).catch(showFailure)
                    }
                  >
                    Remove
                  </Button>
                </div>
              ))}
            </div>
          </div>
        );
      },
    });
  },
});
