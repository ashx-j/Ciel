import { PLUGIN_UPLOAD_MAX_BYTES, PLUGIN_UPLOAD_MAX_FILES } from "@t3tools/contracts";
import { msg } from "gt-react";

import { type FolderDropTarget, resolveDroppedFolderPath } from "../components/chat/folderDrop";
import { m } from "../i18n/messages";

const MANIFEST_FILE = "ciel-plugin.json";
const MAX_DEPTH = 32;

/** One file of a plugin folder, by its path inside the folder with `/` separators. */
export interface PluginFolderFile {
  readonly path: string;
  readonly contents: File;
}

/** A plugin folder the user dropped or picked. */
export interface PluginFolder {
  readonly name: string;
  /** Where the folder is on this computer, when the desktop app can tell. */
  readonly localPath: string | null;
  /** Rejects with an error meant for the user when the folder is not a plugin or too large. */
  readonly read: () => Promise<ReadonlyArray<PluginFolderFile>>;
}

// Version control history and installed dependencies are never part of a built plugin.
const LEFT_OUT = new Set([".git", "node_modules"]);
const isLeftOut = (path: string) => path.split("/").some((segment) => LEFT_OUT.has(segment));

const notAPlugin = (name: string) =>
  new Error(
    m(
      msg("{name} has no {manifest}, so it is not a Ciel plugin.", {
        name,
        manifest: MANIFEST_FILE,
      }),
    ),
  );

// Names the top-level entry holding the most bytes, which is usually the reason.
const tooLarge = (name: string, files: ReadonlyArray<PluginFolderFile>) => {
  const bytesByEntry = new Map<string, number>();
  for (const { path, contents } of files) {
    const entry = path.split("/")[0] ?? path;
    bytesByEntry.set(entry, (bytesByEntry.get(entry) ?? 0) + contents.size);
  }
  const [largest] = [...bytesByEntry].toSorted((a, b) => b[1] - a[1]);
  const limits = {
    name,
    files: PLUGIN_UPLOAD_MAX_FILES,
    megabytes: PLUGIN_UPLOAD_MAX_BYTES / 1024 / 1024,
  };
  return new Error(
    largest === undefined
      ? m(
          msg(
            "{name} is too large. A plugin folder can have up to {files} files and {megabytes} MB. Build the plugin and add the folder with only what it needs.",
            limits,
          ),
        )
      : m(
          msg(
            "{name} is too large. A plugin folder can have up to {files} files and {megabytes} MB, and most of it is in {entry}. Build the plugin and add the folder with only what it needs.",
            { ...limits, entry: largest[0] },
          ),
        ),
  );
};

const checkSize = (name: string, files: ReadonlyArray<PluginFolderFile>) => {
  const bytes = files.reduce((total, { contents }) => total + contents.size, 0);
  if (files.length > PLUGIN_UPLOAD_MAX_FILES || bytes > PLUGIN_UPLOAD_MAX_BYTES) {
    throw tooLarge(name, files);
  }
  return files;
};

// `readEntries` hands out a folder's entries in batches and signals the end with an empty one.
async function entriesOf(folder: FileSystemDirectoryEntry) {
  const reader = folder.createReader();
  const entries: Array<FileSystemEntry> = [];
  for (;;) {
    const batch = await new Promise<Array<FileSystemEntry>>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (batch.length === 0) return entries;
    entries.push(...batch);
  }
}

const isDirectoryEntry = (entry: FileSystemEntry): entry is FileSystemDirectoryEntry =>
  entry.isDirectory;
const isFileEntry = (entry: FileSystemEntry): entry is FileSystemFileEntry => entry.isFile;

async function readDroppedFolder(folder: FileSystemDirectoryEntry) {
  const top = await entriesOf(folder);
  // Checked first, so dropping a large folder that is not a plugin reads nothing more.
  if (!top.some((entry) => entry.isFile && entry.name === MANIFEST_FILE)) {
    throw notAPlugin(folder.name);
  }
  const files: Array<PluginFolderFile> = [];
  let bytes = 0;
  const visit = async (entries: ReadonlyArray<FileSystemEntry>, prefix: string, depth: number) => {
    if (depth > MAX_DEPTH) throw tooLarge(folder.name, files);
    for (const entry of entries) {
      const path = `${prefix}${entry.name}`;
      if (isDirectoryEntry(entry)) {
        if (!isLeftOut(path)) await visit(await entriesOf(entry), `${path}/`, depth + 1);
        continue;
      }
      if (!isFileEntry(entry)) continue;
      const contents = await new Promise<File>((resolve, reject) => entry.file(resolve, reject));
      bytes += contents.size;
      // Checked while walking, so a huge folder stops early.
      if (files.length >= PLUGIN_UPLOAD_MAX_FILES || bytes > PLUGIN_UPLOAD_MAX_BYTES) {
        throw tooLarge(folder.name, [...files, { path, contents }]);
      }
      files.push({ path, contents });
    }
  };
  await visit(top, "", 0);
  return files;
}

/**
 * The dropped folders. Read during the drop event: the browser empties the transfer after it.
 * `getPathForFile` is the desktop bridge's, which knows where a dropped folder is.
 */
export function droppedFolders(
  dataTransfer: DataTransfer,
  getPathForFile: ((file: File) => string) | undefined,
): ReadonlyArray<PluginFolder> {
  return Array.from(dataTransfer.items).flatMap((item) => {
    const entry = item.kind === "file" ? item.webkitGetAsEntry() : null;
    if (entry === null || !isDirectoryEntry(entry)) return [];
    const file = item.getAsFile();
    return [
      {
        name: entry.name,
        localPath: file === null ? null : resolveDroppedFolderPath(file, getPathForFile),
        read: () => readDroppedFolder(entry),
      },
    ];
  });
}

/** The folder picked with a `webkitdirectory` file input, from the files it lists. */
export function pickedFolder(
  files: ReadonlyArray<File>,
  getPathForFile: ((file: File) => string) | undefined,
): PluginFolder | undefined {
  const [first] = files;
  const name = first?.webkitRelativePath.split("/")[0];
  if (first === undefined || name === undefined || name === "") return undefined;
  // The first file's path ends with its path inside the picked folder, whatever the separator.
  const firstPath = resolveDroppedFolderPath(first, getPathForFile);
  const insideLength = first.webkitRelativePath.length - name.length;
  return {
    name,
    localPath:
      firstPath === null || firstPath.length <= insideLength
        ? null
        : firstPath.slice(0, firstPath.length - insideLength),
    read: async () => {
      const inside = files
        .map((contents) => ({ path: contents.webkitRelativePath.slice(name.length + 1), contents }))
        .filter(({ path }) => !isLeftOut(path));
      if (!inside.some(({ path }) => path === MANIFEST_FILE)) throw notAPlugin(name);
      return checkSize(name, inside);
    },
  };
}

/**
 * The folder's path as the target server sees it, so it installs from there with no upload and
 * no size limit, or null when the folder must be uploaded: in a browser, or for another machine.
 */
export async function pluginFolderServerPath(
  folder: Pick<PluginFolder, "localPath">,
  target: FolderDropTarget,
  toLocalBackendPath: ((backendId: string, path: string) => Promise<string | null>) | undefined,
): Promise<string | null> {
  if (folder.localPath === null || target === "remote") return null;
  if (target === "local") return folder.localPath;
  return (
    (await toLocalBackendPath?.(target.wslBackendId, folder.localPath).catch(() => null)) ?? null
  );
}
