import { describe, expect, it } from "vite-plus/test";

import { pickedFolder, pluginFolderServerPath } from "./pluginFolders";

const fileAt = (relativePath: string, text = "") => {
  const file = new File([text], relativePath.split("/").at(-1) ?? relativePath);
  Object.defineProperty(file, "webkitRelativePath", { value: relativePath });
  return file;
};

describe("pickedFolder", () => {
  const files = [
    fileAt("my-plugin/src/web.js"),
    fileAt("my-plugin/ciel-plugin.json", "{}"),
    fileAt("my-plugin/node_modules/x/index.js"),
  ];

  it("finds the folder's path on the desktop from its first file", () => {
    const windows = pickedFolder(files, () => "C:\\Users\\user\\my-plugin\\src\\web.js");
    expect(windows?.localPath).toBe("C:\\Users\\user\\my-plugin");
    expect(pickedFolder(files, () => "/home/user/my-plugin/src/web.js")?.localPath).toBe(
      "/home/user/my-plugin",
    );
    // A browser has no paths.
    expect(pickedFolder(files, undefined)?.localPath).toBeNull();
  });

  it("reads the files inside the folder without dependencies", async () => {
    const folder = pickedFolder(files, undefined);
    expect((await folder!.read()).map((file) => file.path)).toEqual([
      "src/web.js",
      "ciel-plugin.json",
    ]);
    await expect(pickedFolder([fileAt("other/a.js")], undefined)!.read()).rejects.toThrow(
      "not a Ciel plugin",
    );
  });
});

describe("pluginFolderServerPath", () => {
  const folder = { localPath: "C:\\plugins\\notes" };
  const toLocalBackendPath = async (backendId: string, path: string) =>
    backendId === "wsl:Ubuntu" ? `/mnt/c/plugins/notes:${path.length}` : null;

  it("installs by path on the desktop's own server, converting for WSL", async () => {
    expect(await pluginFolderServerPath(folder, "local", toLocalBackendPath)).toBe(
      "C:\\plugins\\notes",
    );
    expect(
      await pluginFolderServerPath(folder, { wslBackendId: "wsl:Ubuntu" }, toLocalBackendPath),
    ).toBe("/mnt/c/plugins/notes:16");
  });

  it("uploads to another machine, from a browser, or when WSL can't map the path", async () => {
    expect(await pluginFolderServerPath(folder, "remote", toLocalBackendPath)).toBeNull();
    expect(await pluginFolderServerPath({ localPath: null }, "local", undefined)).toBeNull();
    expect(
      await pluginFolderServerPath(folder, { wslBackendId: "wsl:Debian" }, toLocalBackendPath),
    ).toBeNull();
  });
});
