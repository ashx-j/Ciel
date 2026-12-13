// Written by hand, not built: it needs no React or UI kit.
/** @type {import("../../src/web.ts").WebPluginDefinition} */
export default {
  activate(api) {
    api.commands.register({
      id: "ping",
      title: "Ping",
      desktop: { menu: true, tray: true, globalShortcut: "CommandOrControl+Shift+Y" },
      run: () => api.toast({ title: "Pinged", type: "success" }),
    });
    // The same shortcut as Ping, so the desktop app refuses it as taken by Ping.
    api.commands.register({
      id: "ping-again",
      title: "Ping again",
      desktop: { tray: true, globalShortcut: "CmdOrCtrl+Shift+Y" },
      run: () => api.toast({ title: "Pinged again" }),
    });
    // No modifier, so the desktop app refuses it instead of taking F from every app.
    api.commands.register({
      id: "bare-key",
      title: "Bare key",
      desktop: { globalShortcut: "F" },
      run: () => api.toast({ title: "Bare key" }),
    });
  },
};
