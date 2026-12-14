import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import {
  type ManagedPolicyDocument,
  type ProjectTrackedFolder,
  TaskFolderError,
  ThreadId,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";

import * as ServerConfig from "../config.ts";
import { isSameFile } from "../fileLinks.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolders from "./TaskFolders.ts";
import * as TaskFolderStore from "./TaskFolderStore.ts";
import {
  approveLayoutCommands,
  layerTaskFoldersWithGit,
  revokeCreateCommand,
  taskFoldersTestProjectId as projectId,
  type TaskFoldersTestHost,
  type TaskFoldersTestState,
} from "./TaskFolders.testkit.ts";

const threadId = ThreadId.make("thread:task-folders");
const onWindows = HostProcess.Platform.defaultValue() === "win32";
// The layout commands with no cmd.exe variant below are POSIX shell, and Windows runs them with cmd.exe.
const layoutCommandsUseSh = !onWindows;
const layoutCommand = (posix: string, cmd: string) => (onWindows ? cmd : posix);

const layerFor = (
  state: TaskFoldersTestState,
  policy?: ManagedPolicyDocument,
  host?: TaskFoldersTestHost,
) =>
  layerTaskFoldersWithGit(state, policy, host).pipe(
    Layer.provideMerge(
      GitVcsDriver.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-task-folders-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );

const fixture = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const tmp = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-task-folders-" }),
  );
  const run = (cwd: string, ...args: ReadonlyArray<string>) =>
    git
      .execute({ operation: "task-folders-test", cwd, args })
      .pipe(Effect.map((result) => result.stdout.trim()));
  const repository = Effect.fnUntraced(function* (relative: string) {
    const folder = path.join(tmp, relative);
    yield* fileSystem.makeDirectory(folder, { recursive: true });
    yield* run(folder, "init", "-b", "main");
    yield* run(folder, "config", "user.email", "task-folders@example.test");
    yield* run(folder, "config", "user.name", "Task folders");
    yield* fileSystem.writeFileString(path.join(folder, "README.md"), `${relative}\n`);
    yield* run(folder, "add", ".");
    yield* run(folder, "commit", "-m", "initial");
    return folder;
  });
  const isLink = (target: string) =>
    fileSystem.readLink(target).pipe(Effect.option, Effect.map(Option.isSome));
  // Without Developer Mode, Windows shares a file by a hard link, which has no target to read.
  const assertSharedFile = Effect.fnUntraced(function* (link: string, original: string) {
    if (symlinksSupported) assert.equal(yield* fileSystem.readLink(link), original);
    else assert.isTrue(yield* isSameFile(fileSystem, link, original));
  });
  const worktreeCount = (folder: string) =>
    run(folder, "worktree", "list", "--porcelain").pipe(
      Effect.map((listed) => listed.split("\n").filter((line) => line.startsWith("worktree "))),
      Effect.map((worktrees) => worktrees.length),
    );
  return { fileSystem, path, tmp, run, repository, isLink, assertSharedFile, worktreeCount };
});

const tracked = (...folders: ReadonlyArray<string>): ReadonlyArray<ProjectTrackedFolder> =>
  folders.map((folder) => ({ path: folder, name: folder.split(/[\\/]/).at(-1)! }));

const create = Effect.fnUntraced(function* (
  branch: string,
  repositories?: ReadonlyArray<{ readonly path: string }>,
  baseBranch?: string,
) {
  const taskFolders = yield* TaskFolders.TaskFolders;
  const plan = yield* taskFolders.plan({ projectId, repositories });
  assert.isNotNull(plan);
  return yield* taskFolders.create({
    plan: plan!,
    branch,
    projectStart: { refName: "main", baseRefName: "main" },
    baseBranch,
    startFromOrigin: false,
    projectCommands: "permitted",
  });
});

const withState = <A, E>(
  test: (
    state: TaskFoldersTestState,
  ) => Effect.Effect<A, E, Layer.Success<ReturnType<typeof layerFor>> | Scope.Scope>,
  policy?: ManagedPolicyDocument,
  host?: TaskFoldersTestHost,
) => {
  const state: TaskFoldersTestState = { workspaceRoot: "/unset", trackedFolders: [], thread: null };
  return test(state).pipe(Effect.provide(layerFor(state, policy, host)), Effect.scoped);
};

it.live.skipIf(!symlinksSupported)(
  "lays a plain wrapper out as links around its repositories' worktrees",
  () =>
    withState((state) =>
      Effect.gen(function* () {
        const { fileSystem, path, tmp, run, repository, isLink } = yield* fixture;
        const shop = path.join(tmp, "shop");
        const api = yield* repository("shop/services/api");
        const web = yield* repository("shop/web");
        const unpicked = yield* repository("shop/unpicked");
        yield* fileSystem.makeDirectory(path.join(shop, "notes"));
        yield* fileSystem.makeDirectory(path.join(shop, ".git-not"));
        yield* fileSystem.writeFileString(path.join(shop, "AGENTS.md"), "root rules\n");
        yield* fileSystem.writeFileString(path.join(shop, "services", "README.md"), "services\n");
        const unborn = path.join(shop, "unborn");
        yield* fileSystem.makeDirectory(unborn);
        yield* run(unborn, "init", "-b", "main");
        state.workspaceRoot = shop;
        state.trackedFolders = tracked(api, web, unpicked, unborn, path.join(shop, "notes"));

        const { taskFolder, branch } = yield* create("feature", [
          { path: api },
          { path: web },
          { path: unborn },
        ]);
        const root = taskFolder.root;

        assert.equal(branch, "feature");
        assert.deepEqual(
          { ...taskFolder, repositories: taskFolder.repositories.toSorted(byName) },
          {
            root,
            projectId,
            projectRoot: shop,
            anchor: shop,
            projectPath: root,
            projectIsWorktree: false,
            repositories: [
              {
                repositoryPath: api,
                worktreePath: path.join(root, "services", "api"),
                name: "api",
              },
              { repositoryPath: web, worktreePath: path.join(root, "web"), name: "web" },
            ],
          },
        );
        // Shared with the original, never copied.
        assert.equal(
          yield* fileSystem.readLink(path.join(root, "AGENTS.md")),
          path.join(shop, "AGENTS.md"),
        );
        assert.isTrue(yield* isLink(path.join(root, "notes")));
        // The folder leading to a repository is real, and still shows what else it holds.
        assert.isFalse(yield* isLink(path.join(root, "services")));
        assert.isTrue(yield* isLink(path.join(root, "services", "README.md")));
        // A tracked repository that was not chosen is absent: a link would be the original checkout.
        assert.isFalse(yield* fileSystem.exists(path.join(root, "unpicked")));
        // So is a chosen one with no commit yet, which has nothing to branch from.
        assert.isFalse(yield* fileSystem.exists(path.join(root, "unborn")));
        assert.isFalse(yield* fileSystem.exists(path.join(root, ".git")));
        for (const worktree of [path.join(root, "services", "api"), path.join(root, "web")]) {
          assert.equal(yield* run(worktree, "symbolic-ref", "--short", "HEAD"), "feature");
        }
        const taskFolders = yield* TaskFolders.TaskFolders;
        assert.deepEqual(yield* taskFolders.find(path.join(root, "web", "src")), taskFolder);

        // A file of the thread's own keeps the folder, and a folder that stays keeps its links.
        yield* fileSystem.writeFileString(path.join(root, "draft.md"), "mine\n");
        yield* taskFolders.remove({
          root,
          force: false,
          forget: true,
          projectCommands: "permitted",
        });
        assert.equal(
          yield* fileSystem.readLink(path.join(root, "AGENTS.md")),
          path.join(shop, "AGENTS.md"),
        );
      }),
    ),
);

const byName = (left: { readonly name: string }, right: { readonly name: string }) =>
  left.name.localeCompare(right.name);

it.live("keeps a Git project and its sibling repository side by side", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, run, repository, worktreeCount } = yield* fixture;
      const ctx = yield* repository("x/ctx");
      const app = yield* repository("x/app");
      // A submodule comes with its repository's worktree, however that repository sets it up.
      const lib = yield* repository("x/app/vendor/lib");
      yield* fileSystem.writeFileString(
        path.join(app, ".gitmodules"),
        '[submodule "lib"]\n\tpath = vendor/lib\n',
      );
      state.workspaceRoot = ctx;
      state.trackedFolders = tracked(app, lib);

      // Named by a client that cannot tell it apart, the submodule is left to its repository.
      const { taskFolder } = yield* create("feature", [{ path: app }, { path: lib }]);

      assert.equal(taskFolder.anchor, path.dirname(ctx));
      assert.equal(taskFolder.projectPath, path.join(taskFolder.root, "ctx"));
      assert.isTrue(taskFolder.projectIsWorktree);
      assert.deepEqual(taskFolder.repositories, [
        { repositoryPath: app, worktreePath: path.join(taskFolder.root, "app"), name: "app" },
      ]);
      // `../app` from the thread's folder is the thread's own checkout of it.
      assert.equal(
        yield* run(
          path.join(taskFolder.projectPath, "..", "app"),
          "symbolic-ref",
          "--short",
          "HEAD",
        ),
        "feature",
      );
      assert.equal(
        yield* run(taskFolder.projectPath, "symbolic-ref", "--short", "HEAD"),
        "feature",
      );
      assert.equal(yield* worktreeCount(ctx), 2);
      assert.equal(yield* worktreeCount(lib), 1);

      // A file the thread left beside its checkouts keeps the folder, and the record of it.
      const taskFolders = yield* TaskFolders.TaskFolders;
      const { root } = taskFolder;
      yield* fileSystem.writeFileString(path.join(root, "notes.md"), "mine\n");
      const first = yield* taskFolders.remove({
        root,
        force: false,
        forget: true,
        projectCommands: "permitted",
      });
      assert.deepEqual(
        first.kept.map((entry) => entry.path),
        [root],
      );
      assert.isNotNull(yield* taskFolders.find(root));
      const second = yield* taskFolders.remove({
        root,
        force: true,
        forget: true,
        projectCommands: "permitted",
      });
      assert.deepEqual(second.kept, []);
      assert.isFalse(yield* fileSystem.exists(root));
      assert.isNull(yield* taskFolders.find(root));
    }),
  ),
);

it.effect("finds no common folder for two Windows drives instead of climbing forever", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    assert.equal(
      TaskFolders.commonAncestor(path, ["C:\\work\\shop", "C:\\work\\libs\\api"]),
      "C:\\work",
    );
    assert.isNull(TaskFolders.commonAncestor(path, ["C:\\work\\shop", "D:\\api"]));
    // A repository on another drive is left out of the layout, not in the way of the rest.
    assert.deepEqual(
      TaskFolders.layoutAnchor(path, "C:\\work\\shop", ["D:\\api", "C:\\work\\libs\\api"]),
      { anchor: "C:\\work", unreachable: ["D:\\api"] },
    );
  }).pipe(Effect.provide(NodePath.layerWin32)),
);

it.live.each([{ projectIsRepository: false }, { projectIsRepository: true }])(
  "gives two creations on one branch a folder each, project is a repository=$projectIsRepository",
  ({ projectIsRepository }) =>
    withState((state) =>
      Effect.gen(function* () {
        const { fileSystem, path, tmp, repository } = yield* fixture;
        const shop = projectIsRepository ? yield* repository("shop") : path.join(tmp, "shop");
        const api = yield* repository("shop/api");
        state.workspaceRoot = shop;
        state.trackedFolders = tracked(api);

        // Git gives the branch to one of them; the other's rollback must leave that one's folder.
        const exits = yield* Effect.all(
          [Effect.exit(create("feature")), Effect.exit(create("feature"))],
          {
            concurrency: 2,
          },
        );

        const created = exits.flatMap((exit) =>
          Exit.isSuccess(exit) ? [exit.value.taskFolder] : [],
        );
        assert.isAtLeast(created.length, 1);
        assert.equal(new Set(created.map((taskFolder) => taskFolder.root)).size, created.length);
        for (const taskFolder of created) {
          assert.isTrue(yield* fileSystem.exists(path.join(taskFolder.root, "api", "README.md")));
        }
      }),
    ),
);

it.live.each([{ projectIsRepository: true }, { projectIsRepository: false }])(
  "answers an existing thread's worktree request with a task folder, project is a repository=$projectIsRepository",
  ({ projectIsRepository }) =>
    withState((state) =>
      Effect.gen(function* () {
        const { path, tmp, run, repository } = yield* fixture;
        const shop = projectIsRepository ? yield* repository("shop") : path.join(tmp, "shop");
        const api = yield* repository("shop/api");
        const web = yield* repository("web");
        state.workspaceRoot = shop;
        state.trackedFolders = tracked(api, web);
        const taskFolders = yield* TaskFolders.TaskFolders;
        const request = { cwd: shop, refName: "main", newRefName: "feature", path: null };

        const created = yield* taskFolders.createForProjectFolder(request, {
          projectCommands: "permitted",
        });

        const taskFolder = yield* taskFolders.find(created!.worktree.path);
        assert.deepEqual(created, {
          worktree: { path: taskFolder!.projectPath, refName: "feature" },
        });
        assert.equal(taskFolder!.projectIsWorktree, projectIsRepository);
        assert.sameMembers(
          taskFolder!.repositories.map((entry) => entry.repositoryPath),
          [api, web],
        );
        for (const worktree of [
          ...(projectIsRepository ? [taskFolder!.projectPath] : []),
          ...taskFolder!.repositories.map((entry) => entry.worktreePath),
        ]) {
          assert.equal(yield* run(worktree, "symbolic-ref", "--short", "HEAD"), "feature");
        }
        // A chosen path, an existing branch and a folder that is no project stay single worktrees.
        for (const single of [
          { ...request, path: path.join(tmp, "elsewhere") },
          { cwd: shop, refName: "main", path: null },
          { ...request, cwd: web },
        ]) {
          assert.isNull(
            yield* taskFolders.createForProjectFolder(single, { projectCommands: "permitted" }),
          );
        }
      }),
    ),
);

it.live("puts a clone the project ignores inside the project's worktree", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, run, repository } = yield* fixture;
      const project = yield* repository("p");
      yield* fileSystem.writeFileString(path.join(project, ".gitignore"), "vendor/\n");
      yield* run(project, "add", ".");
      yield* run(project, "commit", "-m", "ignore vendor");
      const lib = yield* repository("p/vendor/lib");
      state.workspaceRoot = project;
      state.trackedFolders = tracked(lib);

      const { taskFolder } = yield* create("feature");

      assert.equal(taskFolder.projectPath, taskFolder.root);
      assert.equal(
        taskFolder.repositories[0]?.worktreePath,
        path.join(taskFolder.root, "vendor", "lib"),
      );
      assert.equal(
        yield* run(path.join(taskFolder.root, "vendor", "lib"), "symbolic-ref", "--short", "HEAD"),
        "feature",
      );
      assert.equal(yield* run(taskFolder.root, "status", "--porcelain"), "");
    }),
  ),
);

it.live("creates the task folder when the project's checkout hook already linked a clone", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, run, repository } = yield* fixture;
      const project = yield* repository("p");
      yield* fileSystem.writeFileString(path.join(project, ".gitignore"), "vendor/\n");
      yield* run(project, "add", ".");
      yield* run(project, "commit", "-m", "ignore vendor");
      const lib = yield* repository("p/vendor/lib");
      // Like many projects with vendored clones, a new worktree links them back to the checkout.
      const hooks = path.join(tmp, "hooks");
      yield* fileSystem.makeDirectory(hooks);
      yield* fileSystem.writeFileString(
        path.join(hooks, "post-checkout"),
        `#!/bin/sh\nmkdir -p vendor && ln -s "${lib}" vendor/lib\n`,
        { mode: 0o755 },
      );
      yield* run(project, "config", "core.hooksPath", hooks);
      state.workspaceRoot = project;
      state.trackedFolders = tracked(lib);

      const created = yield* create("feature").pipe(Effect.exit);

      assert.isTrue(Exit.isSuccess(created), String(Exit.isFailure(created) && created.cause));
    }),
  ),
);

it.live("leaves a hook's link to an empty folder alone", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, run, repository } = yield* fixture;
      const project = yield* repository("p");
      yield* fileSystem.writeFileString(path.join(project, ".gitignore"), "vendor/\n");
      yield* run(project, "add", ".");
      yield* run(project, "commit", "-m", "ignore vendor");
      const lib = yield* repository("p/vendor/lib");
      const target = path.join(tmp, "empty");
      yield* fileSystem.makeDirectory(target);
      const hooks = path.join(tmp, "hooks");
      yield* fileSystem.makeDirectory(hooks);
      yield* fileSystem.writeFileString(
        path.join(hooks, "post-checkout"),
        `#!/bin/sh\nmkdir -p vendor && ln -s "${target}" vendor/lib\n`,
        { mode: 0o755 },
      );
      yield* run(project, "config", "core.hooksPath", hooks);
      state.workspaceRoot = project;
      state.trackedFolders = tracked(lib);

      const created = yield* create("feature").pipe(Effect.exit);

      assert.isTrue(Exit.isSuccess(created), String(Exit.isFailure(created) && created.cause));
      assert.deepStrictEqual(yield* fileSystem.readDirectory(target), []);
    }),
  ),
);

it.live.skipIf(!symlinksSupported)(
  "treats a project folder inside a larger repository as plain",
  () =>
    withState((state) =>
      Effect.gen(function* () {
        const { fileSystem, path, repository, worktreeCount } = yield* fixture;
        const big = yield* repository("big");
        const pkg = path.join(big, "pkg");
        const tool = yield* repository("big/pkg/tool");
        yield* fileSystem.writeFileString(path.join(pkg, "notes.md"), "notes\n");
        state.workspaceRoot = pkg;
        state.trackedFolders = tracked(tool);

        const { taskFolder } = yield* create("feature");

        assert.isFalse(taskFolder.projectIsWorktree);
        assert.equal(taskFolder.projectPath, taskFolder.root);
        assert.isFalse(yield* fileSystem.exists(path.join(taskFolder.root, ".git")));
        assert.equal(
          yield* fileSystem.readLink(path.join(taskFolder.root, "notes.md")),
          path.join(pkg, "notes.md"),
        );
        // The parent repository is never checked out.
        assert.equal(yield* worktreeCount(big), 1);
        assert.equal(yield* worktreeCount(tool), 2);
      }),
    ),
);

it.live.skipIf(!layoutCommandsUseSh)(
  "adopts the checkouts a project's own layout command makes, and runs its teardown",
  () =>
    withState((state) =>
      Effect.gen(function* () {
        const { fileSystem, path, tmp, run, repository, worktreeCount } = yield* fixture;
        const shop = path.join(tmp, "shop");
        const api = yield* repository("shop/api");
        const web = yield* repository("shop/web");
        // The project checks `api` out itself, copies its build cache and leaves `web` out.
        yield* fileSystem.writeFileString(
          path.join(shop, "ciel.json"),
          JSON.stringify({
            worktreeLayout: {
              // A plain project's folder is no worktree, even when the command leaves a `.git` there.
              create:
                'mkdir -p "$CIEL_WORKTREE_PROJECT_PATH/cache" && git init -q "$CIEL_WORKTREE_PROJECT_PATH" && printf %s "$CIEL_WORKTREE_REPOSITORIES" > "$CIEL_WORKTREE_PROJECT_PATH/chosen" && git -C "$CIEL_PROJECT_ROOT/api" worktree add -q -b "$CIEL_WORKTREE_BRANCH" "$CIEL_WORKTREE_PROJECT_PATH/api" "$CIEL_WORKTREE_BASE"',
              // Cleanup never deletes files that exist only here, so the teardown clears its own.
              remove:
                'touch "$CIEL_PROJECT_ROOT/torn-down" && rm -rf "$CIEL_WORKTREE_PROJECT_PATH/cache" "$CIEL_WORKTREE_PROJECT_PATH/chosen" "$CIEL_WORKTREE_PROJECT_PATH/.git"',
            },
          }),
        );
        state.workspaceRoot = shop;
        state.trackedFolders = tracked(api, web);
        yield* approveLayoutCommands;

        const { taskFolder } = yield* create("feature", undefined, "main");

        assert.isFalse(taskFolder.projectIsWorktree);
        assert.deepEqual(taskFolder.repositories, [
          { repositoryPath: api, worktreePath: path.join(taskFolder.root, "api"), name: "api" },
        ]);
        assert.isTrue(yield* fileSystem.exists(path.join(taskFolder.root, "cache")));
        assert.equal(
          yield* fileSystem.readFileString(path.join(taskFolder.root, "chosen")),
          `${api}\n${web}`,
        );
        assert.equal(
          yield* run(path.join(taskFolder.root, "api"), "symbolic-ref", "--short", "HEAD"),
          "feature",
        );
        assert.equal(yield* worktreeCount(web), 1);

        // Storage cleanup inspects each checkout; the teardown runs once all of them may go.
        yield* (yield* TaskFolders.TaskFolders).remove({
          root: taskFolder.root,
          force: true,
          forget: true,
          projectCommands: "permitted",
          inspect: () => Effect.succeed({ keep: null, force: true }),
        });
        assert.isTrue(yield* fileSystem.exists(path.join(shop, "torn-down")));
        // What the teardown left is removed as usual.
        assert.equal(yield* worktreeCount(api), 1);
        assert.isFalse(yield* fileSystem.exists(taskFolder.root));
      }),
    ),
);

it.live("keeps a checkout that gained work while its folder's remove command waited its turn", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, repository } = yield* fixture;
      const shop = path.join(tmp, "shop");
      const api = yield* repository("shop/api");
      const ran = path.join(tmp, "ran");
      // The project's teardown clears a checkout's drafts.
      yield* fileSystem.writeFileString(
        path.join(shop, "ciel.json"),
        JSON.stringify({
          worktreeLayout: {
            // The project's folder is the task folder's root, which exists before the command runs.
            create: layoutCommand(
              `mkdir -p "$CIEL_WORKTREE_PROJECT_PATH" && git -C "$CIEL_PROJECT_ROOT/api" worktree add -q -b "$CIEL_WORKTREE_BRANCH" "$CIEL_WORKTREE_PROJECT_PATH/api"`,
              `git -C %CIEL_PROJECT_ROOT%\\api worktree add -q -b %CIEL_WORKTREE_BRANCH% %CIEL_WORKTREE_PROJECT_PATH%\\api`,
            ),
            remove: layoutCommand(
              `echo "$CIEL_WORKTREE_ROOT" >> "${ran}"; rm -f "$CIEL_WORKTREE_PROJECT_PATH/api/draft.txt"`,
              `(echo %CIEL_WORKTREE_ROOT%)>>${ran} & if exist %CIEL_WORKTREE_PROJECT_PATH%\\api\\draft.txt del %CIEL_WORKTREE_PROJECT_PATH%\\api\\draft.txt`,
            ),
          },
        }),
      );
      state.workspaceRoot = shop;
      state.trackedFolders = tracked(api);
      yield* approveLayoutCommands;
      const first = (yield* create("first")).taskFolder;
      const second = (yield* create("second")).taskFolder;
      const draft = path.join(second.root, "api", "draft.txt");
      const taskFolders = yield* TaskFolders.TaskFolders;

      // The first removal's command holds the project's turn until it is let go.
      const started = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      state.onLayoutCommand = Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(finish)),
      );
      const holding = yield* taskFolders
        .remove({ root: first.root, force: true, forget: true, projectCommands: "permitted" })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(started);

      // The second removal finds its checkout clean, then waits for the first one's command.
      const inspected = yield* Deferred.make<void>();
      const waiting = yield* taskFolders
        .remove({
          root: second.root,
          force: false,
          forget: true,
          projectCommands: "permitted",
          inspect: () =>
            fileSystem.exists(draft).pipe(
              Effect.orElseSucceed(() => true),
              Effect.map((hasDraft) => ({
                keep: hasDraft ? "has a draft" : null,
                force: false,
              })),
              Effect.tap(() => Deferred.succeed(inspected, undefined)),
            ),
        })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(inspected);
      yield* fileSystem.writeFileString(draft, "work in progress\n");
      yield* Deferred.succeed(finish, undefined);

      yield* Fiber.join(holding);
      const removal = yield* Fiber.join(waiting);
      assert.equal(
        (yield* fileSystem.readFileString(ran)).replaceAll("\r\n", "\n"),
        `${first.root}\n`,
      );
      assert.equal(yield* fileSystem.readFileString(draft), "work in progress\n");
      assert.deepInclude(removal.kept, {
        path: path.join(second.root, "api"),
        reason: "has a draft",
      });
    }),
  ),
);

it.live("leaves a project's layout commands out for a request that may not run them", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, run, repository, worktreeCount } = yield* fixture;
      const shop = path.join(tmp, "shop");
      const api = yield* repository("shop/api");
      const ran = path.join(tmp, "ran");
      yield* fileSystem.writeFileString(
        path.join(shop, "ciel.json"),
        JSON.stringify({
          worktreeLayout: {
            // The project's folder is the task folder's root, which exists before the command runs.
            create: layoutCommand(
              `echo create >> "${ran}" && mkdir -p "$CIEL_WORKTREE_PROJECT_PATH" && git -C "$CIEL_PROJECT_ROOT/api" worktree add -q -b "$CIEL_WORKTREE_BRANCH" "$CIEL_WORKTREE_PROJECT_PATH/api"`,
              `(echo create)>>${ran} && git -C %CIEL_PROJECT_ROOT%\\api worktree add -q -b %CIEL_WORKTREE_BRANCH% %CIEL_WORKTREE_PROJECT_PATH%\\api`,
            ),
            remove: layoutCommand(`echo remove >> "${ran}"`, `(echo remove)>>${ran}`),
          },
        }),
      );
      state.workspaceRoot = shop;
      state.trackedFolders = tracked(api);
      yield* approveLayoutCommands;
      const taskFolders = yield* TaskFolders.TaskFolders;

      const refused = yield* taskFolders
        .createForProjectFolder(
          { cwd: shop, refName: "main", newRefName: "feature", path: null },
          { projectCommands: "request-not-permitted" },
        )
        .pipe(Effect.flip);
      assert.include(refused.detail, "not permitted to run");
      assert.isFalse(yield* fileSystem.exists(ran));
      assert.equal(yield* worktreeCount(api), 1);
      assert.equal(yield* run(api, "branch", "--list", "feature"), "");

      const { taskFolder } = yield* create("feature");
      assert.equal((yield* fileSystem.readFileString(ran)).replaceAll("\r\n", "\n"), "create\n");
      // A missing checkout comes back plain, and the folder goes without the project's teardown.
      yield* fileSystem.remove(path.join(taskFolder.root, "api"), { recursive: true });
      yield* run(api, "worktree", "prune");
      yield* taskFolders.restore({
        taskFolder,
        branch: "feature",
        projectCommands: "request-not-permitted",
        recreate: (checkout) =>
          run(checkout.repositoryPath, "worktree", "add", "-q", checkout.worktreePath, "feature"),
      });
      assert.equal(yield* worktreeCount(api), 2);
      assert.isTrue(
        yield* taskFolders.removeIfTaskFolder({
          path: taskFolder.root,
          force: true,
          projectCommands: "request-not-permitted",
        }),
      );
      assert.equal((yield* fileSystem.readFileString(ran)).replaceAll("\r\n", "\n"), "create\n");
      assert.isFalse(yield* fileSystem.exists(taskFolder.root));
    }),
  ),
);

it.live.skipIf(!layoutCommandsUseSh)(
  "removes what a failed layout command checked out, and refuses a checkout it cannot own",
  () =>
    withState((state) =>
      Effect.gen(function* () {
        const { fileSystem, path, tmp, run, repository, worktreeCount } = yield* fixture;
        const shop = path.join(tmp, "shop");
        const api = yield* repository("shop/api");
        // Not chosen, so the thread's branch name is not moved past the `feature` it has.
        const web = yield* repository("shop/web");
        yield* run(web, "branch", "feature");
        state.workspaceRoot = shop;
        const taskFolders = yield* TaskFolders.TaskFolders;
        const attempt = Effect.fnUntraced(function* (command: string) {
          yield* fileSystem.writeFileString(
            path.join(shop, "ciel.json"),
            JSON.stringify({ worktreeLayout: { create: command } }),
          );
          yield* approveLayoutCommands;
          const plan = yield* taskFolders.plan({ projectId, repositories: [{ path: api }] });
          return yield* taskFolders
            .create({
              plan: plan!,
              branch: "feature",
              projectStart: { refName: "main", baseRefName: "main" },
              startFromOrigin: false,
              projectCommands: "permitted",
            })
            .pipe(Effect.flip);
        });

        yield* attempt(
          'mkdir -p "$CIEL_WORKTREE_PROJECT_PATH" && git -C "$CIEL_PROJECT_ROOT/api" worktree add -q -b "$CIEL_WORKTREE_BRANCH" "$CIEL_WORKTREE_PROJECT_PATH/api" && exit 1',
        );
        assert.equal(yield* worktreeCount(api), 1);

        // A clone has no worktree registration to remove, and no thread branch to rename.
        const refused = yield* attempt(
          'mkdir -p "$CIEL_WORKTREE_PROJECT_PATH" && git clone -q "$CIEL_PROJECT_ROOT/api" "$CIEL_WORKTREE_PROJECT_PATH/api"',
        );
        assert.include(refused.detail, "is not a Git worktree of");

        // The refused checkout's folder is deleted, so its registration must go too.
        const wrongBranch = yield* attempt(
          'mkdir -p "$CIEL_WORKTREE_PROJECT_PATH" && git -C "$CIEL_PROJECT_ROOT/api" worktree add -q -b other "$CIEL_WORKTREE_PROJECT_PATH/api"',
        );
        assert.include(wrongBranch.detail, "is not on the branch feature");
        assert.equal(yield* worktreeCount(api), 1);

        // A branch that was there before the command checked it out outlives the rollback.
        yield* attempt(
          'mkdir -p "$CIEL_WORKTREE_PROJECT_PATH" && git -C "$CIEL_PROJECT_ROOT/web" worktree add -q "$CIEL_WORKTREE_PROJECT_PATH/web" "$CIEL_WORKTREE_BRANCH" && exit 1',
        );
        assert.equal(yield* worktreeCount(web), 1);
        assert.deepEqual((yield* run(web, "branch", "--format=%(refname:short)")).split("\n"), [
          "feature",
          "main",
        ]);
      }),
    ),
);

// A project that is itself a linked worktree registers its worktrees in the repository it follows.
it.live.each([{ linked: false }, { linked: true }])(
  "runs the layout command of a project that tracks no other repository, linked worktree=$linked",
  ({ linked }, ctx) =>
    withState((state) =>
      Effect.gen(function* () {
        if (!layoutCommandsUseSh) return ctx.skip();
        const { fileSystem, path, tmp, run, repository, worktreeCount } = yield* fixture;
        const origin = yield* repository(linked ? "origin" : "mono");
        const mono = path.join(tmp, "mono");
        if (linked) yield* run(origin, "worktree", "add", "-q", "-b", "dev", mono);
        yield* fileSystem.writeFileString(
          path.join(mono, "ciel.json"),
          JSON.stringify({
            worktreeLayout: {
              create:
                '(git worktree add -q "$CIEL_WORKTREE_PROJECT_PATH" "$CIEL_WORKTREE_BRANCH" 2>/dev/null || git worktree add -q -b "$CIEL_WORKTREE_BRANCH" "$CIEL_WORKTREE_PROJECT_PATH") && touch "$CIEL_WORKTREE_PROJECT_PATH/prepared"',
            },
          }),
        );
        state.workspaceRoot = mono;
        state.trackedFolders = [];
        yield* approveLayoutCommands;

        const { taskFolder } = yield* create("feature");

        assert.isTrue(taskFolder.projectIsWorktree);
        assert.deepEqual(taskFolder.repositories, []);
        assert.equal(
          yield* run(taskFolder.projectPath, "symbolic-ref", "--short", "HEAD"),
          "feature",
        );
        const prepared = path.join(taskFolder.projectPath, "prepared");
        assert.isTrue(yield* fileSystem.exists(prepared));

        // A folder that went missing is rebuilt by the same command, not as a bare checkout.
        const taskFolders = yield* TaskFolders.TaskFolders;
        yield* fileSystem.remove(taskFolder.root, { recursive: true });
        yield* run(mono, "worktree", "prune");
        yield* taskFolders.restore({
          taskFolder,
          branch: "feature",
          projectCommands: "permitted",
          recreate: () => Effect.die("the layout command rebuilds the folder"),
        });
        assert.isTrue(yield* fileSystem.exists(prepared));

        yield* taskFolders.remove({
          root: taskFolder.root,
          force: true,
          forget: true,
          projectCommands: "permitted",
        });
        assert.equal(yield* worktreeCount(mono), linked ? 2 : 1);
      }),
    ),
);

it.live("starts each repository from the base branch where it has one", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { path, tmp, run, repository } = yield* fixture;
      const api = yield* repository("shop/api");
      const web = yield* repository("shop/web");
      yield* run(api, "checkout", "-b", "release");
      yield* run(api, "commit", "--allow-empty", "-m", "release work");
      yield* run(api, "checkout", "main");
      state.workspaceRoot = path.join(tmp, "shop");
      state.trackedFolders = tracked(api, web);

      const { taskFolder } = yield* create("feature", undefined, "release");

      const head = (cwd: string, ref: string) => run(cwd, "rev-parse", ref);
      assert.equal(
        yield* head(path.join(taskFolder.root, "api"), "HEAD"),
        yield* head(api, "release"),
      );
      assert.equal(
        yield* head(path.join(taskFolder.root, "web"), "HEAD"),
        yield* head(web, "main"),
      );
      // A worktree an existing thread asks for starts its repositories from the chosen base too.
      const requested = yield* (yield* TaskFolders.TaskFolders).createForProjectFolder(
        { cwd: state.workspaceRoot, refName: "release", newRefName: "later", path: null },
        { projectCommands: "permitted" },
      );
      assert.equal(
        yield* head(path.join(requested!.worktree.path, "api"), "HEAD"),
        yield* head(api, "release"),
      );

      // `HEAD` is what a client sends for no base: the local default branch, unpushed work and
      // all, not the remote's last-fetched one.
      yield* run(tmp, "clone", "-q", "--bare", web, "web-origin.git");
      yield* run(web, "remote", "add", "origin", path.join(tmp, "web-origin.git"));
      yield* run(web, "fetch", "-q", "origin");
      yield* run(web, "remote", "set-head", "origin", "main");
      yield* run(web, "commit", "--allow-empty", "-m", "unpushed");
      const unset = yield* create("no-base", [{ path: web }], "HEAD");
      assert.equal(
        yield* head(path.join(unset.taskFolder.root, "web"), "HEAD"),
        yield* head(web, "main"),
      );
    }),
  ),
);

it.live("gives every repository one branch name when one of them already has it", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { path, tmp, run, repository } = yield* fixture;
      const api = yield* repository("shop/api");
      const web = yield* repository("shop/web");
      yield* run(web, "branch", "feature");
      state.workspaceRoot = path.join(tmp, "shop");
      state.trackedFolders = tracked(api, web);

      const { taskFolder, branch } = yield* create("feature");

      assert.equal(branch, "feature-2");
      for (const repositoryWorktree of taskFolder.repositories) {
        assert.equal(
          yield* run(repositoryWorktree.worktreePath, "symbolic-ref", "--short", "HEAD"),
          "feature-2",
        );
      }
      assert.deepEqual((yield* run(api, "branch", "--format=%(refname:short)")).split("\n"), [
        "feature-2",
        "main",
      ]);

      const renamed = yield* (yield* TaskFolders.TaskFolders).renameBranch({
        root: taskFolder.root,
        oldBranch: "feature-2",
        // Taken in `web` only, so every checkout moves past it together.
        newBranch: "feature",
      });
      assert.equal(renamed.branch, "feature-2");
      yield* run(api, "branch", "fix-login");
      assert.deepEqual(
        yield* (yield* TaskFolders.TaskFolders).renameBranch({
          root: taskFolder.root,
          oldBranch: "feature-2",
          newBranch: "fix-login",
        }),
        { branch: "fix-login-2" },
      );
      assert.equal(
        yield* run(path.join(taskFolder.root, "web"), "symbolic-ref", "--short", "HEAD"),
        "fix-login-2",
      );
    }),
  ),
);

it.live("removes what it created when one repository fails", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, run, repository, worktreeCount } = yield* fixture;
      const api = yield* repository("shop/api");
      // Git keeps its worktrees in a folder of this name, so none can be added here.
      const broken = yield* repository("shop/broken");
      yield* fileSystem.writeFileString(path.join(broken, ".git", "worktrees"), "");
      yield* fileSystem.writeFileString(path.join(tmp, "shop", "AGENTS.md"), "rules\n");
      state.workspaceRoot = path.join(tmp, "shop");
      state.trackedFolders = tracked(api, broken);
      const config = yield* ServerConfig.ServerConfig;

      const error = yield* create("feature").pipe(Effect.flip);

      assert.include(String((error as { readonly detail?: string }).detail), "broken worktree");
      assert.equal(yield* worktreeCount(api), 1);
      assert.equal(yield* run(api, "branch", "--format=%(refname:short)"), "main");
      assert.deepEqual(yield* fileSystem.readDirectory(path.join(config.worktreesDir, "shop")), []);
      assert.deepEqual(yield* (yield* TaskFolderStore.TaskFolderStore).list, []);
      assert.isTrue(yield* fileSystem.exists(path.join(tmp, "shop", "AGENTS.md")));
    }),
  ),
);

it.live("selects every tracked repository up to eight and none beyond", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, repository } = yield* fixture;
      const taskFolders = yield* TaskFolders.TaskFolders;
      // Outside the project folder, so the stored list alone says which are tracked.
      const folders = yield* Effect.forEach(
        Array.from({ length: 9 }, (_, index) => `repos/r${index}`),
        repository,
        { concurrency: 3 },
      );
      const plain = path.join(tmp, "shop", "notes");
      yield* fileSystem.makeDirectory(plain, { recursive: true });
      state.workspaceRoot = path.join(tmp, "shop");

      state.trackedFolders = tracked(plain);
      assert.isNull(yield* taskFolders.plan({ projectId }));
      // A named choice is refused, not dropped, when the project has no repository left.
      assert.include(
        (yield* taskFolders.plan({ projectId, repositories: [{ path: plain }] }).pipe(Effect.flip))
          .detail,
        "is not a Git repository",
      );

      state.trackedFolders = tracked(...folders.slice(0, 8), plain);
      assert.lengthOf((yield* taskFolders.plan({ projectId }))!.repositories, 8);

      state.trackedFolders = tracked(...folders, plain);
      assert.lengthOf((yield* taskFolders.plan({ projectId }))!.repositories, 0);
      const chosen = yield* taskFolders.plan({
        projectId,
        repositories: [{ path: folders[8]! }, { path: `${folders[8]!}${path.sep}` }],
      });
      assert.deepEqual(chosen?.repositories, [{ name: "r8", path: folders[8]! }]);
      assert.isFalse(chosen?.projectIsRepository);

      for (const [requested, detail] of [
        [path.join(tmp, "shop", "untracked"), "is not a tracked folder"],
        [plain, "is not a Git repository"],
      ] as const) {
        const error = yield* taskFolders
          .plan({ projectId, repositories: [{ path: requested }] })
          .pipe(Effect.flip);
        assert.include(error.detail, detail);
      }
    }),
  ),
);

it.live("adds a repository to an existing task folder on the thread's branch", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, run, repository, isLink, assertSharedFile } = yield* fixture;
      const taskFolders = yield* TaskFolders.TaskFolders;
      const shop = path.join(tmp, "shop");
      const api = yield* repository("shop/api");
      const web = yield* repository("shop/web");
      yield* fileSystem.makeDirectory(path.join(shop, "tools"), { recursive: true });
      yield* fileSystem.makeDirectory(path.join(shop, "taken"), { recursive: true });
      yield* fileSystem.makeDirectory(path.join(shop, "unborn"), { recursive: true });
      yield* fileSystem.writeFileString(path.join(shop, "tools", "run.sh"), "#!/bin/sh\n");
      state.workspaceRoot = shop;
      const { taskFolder } = yield* create("feature", [{ path: api }]);
      const root = taskFolder.root;
      assert.isTrue(yield* isLink(path.join(root, "tools")));
      state.thread = { worktreePath: root, branch: "feature" };
      // `late` and `taken` become repositories only after the task folder exists.
      const late = yield* repository("shop/tools/late");
      const taken = yield* repository("shop/taken");

      const withWeb = yield* taskFolders.addRepository({ threadId, repositoryPath: web });
      assert.deepEqual(
        withWeb.repositories.map((entry) => entry.worktreePath),
        [path.join(root, "api"), path.join(root, "web")],
      );
      assert.equal(
        yield* run(path.join(root, "web"), "symbolic-ref", "--short", "HEAD"),
        "feature",
      );

      // The thread's record can lag a rename of its branch; the checkouts say which one it is.
      state.thread = { worktreePath: root, branch: "name-before-the-rename" };
      // The link that stood for `tools` becomes a folder: the worktree, and links to the rest.
      yield* taskFolders.addRepository({ threadId, repositoryPath: late });
      assert.isFalse(yield* isLink(path.join(root, "tools")));
      yield* assertSharedFile(
        path.join(root, "tools", "run.sh"),
        path.join(shop, "tools", "run.sh"),
      );
      assert.equal(
        yield* run(path.join(root, "tools", "late"), "symbolic-ref", "--short", "HEAD"),
        "feature",
      );
      assert.equal(yield* run(late, "symbolic-ref", "--short", "HEAD"), "main");

      // The link to the original checkout is one this service made; a folder with files is not.
      yield* fileSystem.remove(path.join(root, "taken"));
      yield* fileSystem.makeDirectory(path.join(root, "taken"));
      yield* fileSystem.writeFileString(path.join(root, "taken", "draft.md"), "mine\n");
      for (const [repositoryPath, detail] of [
        [taken, "already holds files"],
        [web, "already has a worktree"],
        [path.join(shop, "nowhere"), "is not a tracked folder"],
      ] as const) {
        const error = yield* taskFolders
          .addRepository({ threadId, repositoryPath })
          .pipe(Effect.flip);
        assert.include(error.detail, detail);
      }
      assert.lengthOf((yield* taskFolders.find(root))!.repositories, 3);

      // A repository with no commit gets no worktree, and the link it stood behind comes back.
      const unborn = path.join(shop, "unborn");
      yield* run(unborn, "init", "-b", "main");
      yield* taskFolders.addRepository({ threadId, repositoryPath: unborn }).pipe(Effect.flip);
      assert.equal(yield* fileSystem.readLink(path.join(root, "unborn")), unborn);

      // A copy of a checkout Git registered elsewhere is not the thread's worktree: it is not
      // restored over, nor resumed in.
      const webWorktree = path.join(root, "web");
      const moved = path.join(tmp, "web-moved");
      yield* run(web, "worktree", "move", webWorktree, moved);
      yield* fileSystem.copy(moved, webWorktree);
      const refused = yield* taskFolders
        .restore({
          taskFolder: (yield* taskFolders.find(root))!,
          branch: "feature",
          projectCommands: "permitted",
          recreate: () => Effect.die("an existing checkout is never recreated"),
        })
        .pipe(Effect.flip);
      assert.include(refused.detail, "is not a worktree of");
    }),
  ),
);

it.live("keeps a repository git will not remove and removes the rest", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, repository, worktreeCount, assertSharedFile } = yield* fixture;
      const taskFolders = yield* TaskFolders.TaskFolders;
      const shop = path.join(tmp, "shop");
      const api = yield* repository("shop/api");
      const web = yield* repository("shop/web");
      yield* fileSystem.writeFileString(path.join(shop, "AGENTS.md"), "rules\n");
      state.workspaceRoot = shop;
      state.trackedFolders = tracked(api, web);
      const { taskFolder } = yield* create("feature");
      const root = taskFolder.root;
      yield* fileSystem.writeFileString(path.join(root, "api", "README.md"), "uncommitted\n");

      const first = yield* taskFolders.remove({
        root,
        force: false,
        forget: true,
        projectCommands: "permitted",
      });

      assert.deepEqual(first.removed, [path.join(root, "web")]);
      assert.deepEqual(
        first.kept.map((entry) => entry.path),
        [path.join(root, "api")],
      );
      assert.equal(
        yield* fileSystem.readFileString(path.join(root, "api", "README.md")),
        "uncommitted\n",
      );
      assert.equal(yield* worktreeCount(web), 1);
      // The folder stays, so the files it shares with the project stay reachable in it.
      yield* assertSharedFile(path.join(root, "AGENTS.md"), path.join(shop, "AGENTS.md"));
      // The record now lists only what is still on disk.
      assert.deepEqual(
        (yield* taskFolders.find(root))?.repositories.map((entry) => entry.repositoryPath),
        [api],
      );

      const second = yield* taskFolders.remove({
        root,
        force: true,
        forget: true,
        projectCommands: "permitted",
      });

      assert.deepEqual(second.kept, []);
      assert.isFalse(yield* fileSystem.exists(root));
      assert.isNull(yield* taskFolders.find(root));
      assert.equal(yield* worktreeCount(api), 1);
      // Links went; what they pointed at did not.
      assert.equal(yield* fileSystem.readFileString(path.join(shop, "AGENTS.md")), "rules\n");
    }),
  ),
);

it.live("restores a recorded repository the project stopped tracking as its worktree", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, run, repository, isLink, assertSharedFile } = yield* fixture;
      const shop = path.join(tmp, "shop");
      const api = yield* repository("shop/api");
      const web = yield* repository("shop/web");
      state.workspaceRoot = shop;
      const { taskFolder } = yield* create("feature");
      const root = taskFolder.root;

      yield* fileSystem.remove(root, { recursive: true });
      yield* fileSystem.writeFileString(
        path.join(shop, "ciel.json"),
        JSON.stringify({ ignoreRepositories: ["web"] }),
      );
      yield* (yield* TaskFolders.TaskFolders).restore({
        taskFolder,
        branch: "feature",
        projectCommands: "permitted",
        recreate: ({ repositoryPath, worktreePath }) =>
          run(repositoryPath, "worktree", "prune").pipe(
            Effect.andThen(run(repositoryPath, "worktree", "add", "-q", worktreePath, "feature")),
          ),
      });

      // A link there would be the original checkout, on its own branch.
      for (const repositoryPath of [api, web]) {
        const worktree = path.join(root, path.basename(repositoryPath));
        assert.isFalse(yield* isLink(worktree));
        assert.equal(yield* run(worktree, "symbolic-ref", "--short", "HEAD"), "feature");
      }
      yield* assertSharedFile(path.join(root, "ciel.json"), path.join(shop, "ciel.json"));
    }),
  ),
);

it.live("resumes once an excluded dependency's worktree is replaced by a clone", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, run, repository } = yield* fixture;
      const project = yield* repository("phoenix");
      const dependency = yield* repository("phoenix/deps/heroicons");
      state.workspaceRoot = project;
      const { taskFolder } = yield* create("feature");
      const clone = path.join(taskFolder.projectPath, "deps", "heroicons");
      yield* fileSystem.remove(clone, { recursive: true });
      yield* run(taskFolder.projectPath, "clone", "-q", "--local", dependency, clone);
      yield* fileSystem.writeFileString(
        path.join(project, "ciel.json"),
        JSON.stringify({ ignoreRepositories: ["deps"] }),
      );
      const taskFolders = yield* TaskFolders.TaskFolders;
      const restore = taskFolders.restore({
        taskFolder,
        branch: "feature",
        projectCommands: "permitted",
        recreate: () => Effect.die("nothing is missing"),
      });

      // Tracked by hand, the clone is still not the thread's worktree.
      state.trackedFolders = tracked(dependency);
      assert.include((yield* Effect.flip(restore)).detail, "is not a worktree of");

      state.trackedFolders = [];
      yield* restore;
      assert.equal(yield* run(clone, "rev-parse", "--git-dir"), ".git");
      assert.deepEqual((yield* taskFolders.find(taskFolder.root))?.repositories, []);
    }),
  ),
);

// A project whose `ciel.json` lays its own folder out, with a marker file per command that ran.
const layoutProject = Effect.gen(function* () {
  const { fileSystem, path, tmp, run, repository } = yield* fixture;
  const project = yield* repository("project");
  const ran = (name: string) => fileSystem.exists(path.join(tmp, name));
  const writeLayout = (create: string, remove: string) =>
    fileSystem.writeFileString(
      path.join(project, "ciel.json"),
      JSON.stringify({
        worktreeLayout: {
          // Restore runs it again, when the branch is already there.
          create: layoutCommand(
            `touch "${path.join(tmp, create)}" && (git worktree add -q "$CIEL_WORKTREE_PROJECT_PATH" "$CIEL_WORKTREE_BRANCH" 2>/dev/null || git worktree add -q -b "$CIEL_WORKTREE_BRANCH" "$CIEL_WORKTREE_PROJECT_PATH")`,
            `type nul > ${path.join(tmp, create)} && (git worktree add -q %CIEL_WORKTREE_PROJECT_PATH% %CIEL_WORKTREE_BRANCH% 2>nul || git worktree add -q -b %CIEL_WORKTREE_BRANCH% %CIEL_WORKTREE_PROJECT_PATH%)`,
          ),
          remove: layoutCommand(
            `touch "${path.join(tmp, remove)}"`,
            `type nul > ${path.join(tmp, remove)}`,
          ),
        },
      }),
    );
  const createFor = (
    branch: string,
    projectCommands: TaskFolders.ProjectCommandsNow = "permitted",
  ) =>
    Effect.flatMap(TaskFolders.TaskFolders, (taskFolders) =>
      taskFolders.createForProjectFolder(
        { cwd: project, refName: "main", newRefName: branch, path: null },
        { projectCommands },
      ),
    );
  const approved = Effect.flatMap(TaskFolders.TaskFolders, (taskFolders) =>
    taskFolders
      .layoutCommands(projectId)
      .pipe(Effect.map(({ commands }) => commands.map((command) => command.approved))),
  );
  return { fileSystem, path, run, project, ran, writeLayout, createFor, approved };
});

it.live("runs a project's layout command only once its exact text is approved", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { run, project, ran, writeLayout, createFor, approved } = yield* layoutProject;
      yield* writeLayout("create-1", "remove-1");
      state.workspaceRoot = project;

      const unapproved = yield* createFor("one").pipe(Effect.flip);
      assert.include(unapproved.detail, "nobody has approved as it is written now");
      assert.include(unapproved.detail, "Worktree layout in the project's settings");
      assert.isFalse(yield* ran("create-1"));
      assert.equal(yield* run(project, "branch", "--list", "one"), "");
      assert.deepEqual(yield* approved, [false, false]);

      yield* approveLayoutCommands;
      assert.deepEqual(yield* approved, [true, true]);
      assert.isNotNull(yield* createFor("one"));
      assert.isTrue(yield* ran("create-1"));

      // New text is a new command: the approval of the old one does not carry over.
      yield* writeLayout("create-2", "remove-2");
      assert.deepEqual(yield* approved, [false, false]);
      const changed = yield* createFor("two").pipe(Effect.flip);
      assert.include(changed.detail, "nobody has approved as it is written now");
      assert.isFalse(yield* ran("create-2"));

      // The old text coming back is the approved text again.
      yield* writeLayout("create-1", "remove-1");
      assert.deepEqual(yield* approved, [true, true]);
    }),
  ),
);

it.live("removes and restores a thread folder without layout commands nobody approved", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, run, project, ran, writeLayout, createFor } = yield* layoutProject;
      yield* writeLayout("create-1", "remove-1");
      state.workspaceRoot = project;
      yield* approveLayoutCommands;
      const kept = yield* createFor("kept");
      const gone = yield* createFor("gone");
      const taskFolders = yield* TaskFolders.TaskFolders;
      const keptFolder = (yield* taskFolders.find(kept!.worktree.path))!;
      yield* writeLayout("create-2", "remove-2");

      // A missing checkout comes back plain.
      yield* fileSystem.remove(kept!.worktree.path, { recursive: true });
      yield* run(project, "worktree", "prune");
      yield* taskFolders.restore({
        taskFolder: keptFolder,
        branch: "kept",
        projectCommands: "permitted",
        recreate: (checkout) =>
          run(checkout.repositoryPath, "worktree", "add", "-q", checkout.worktreePath, "kept"),
      });
      assert.isFalse(yield* ran("create-2"));
      assert.equal(yield* run(kept!.worktree.path, "symbolic-ref", "--short", "HEAD"), "kept");

      // The folder goes, its checkouts with it, and the project's teardown stays unrun.
      assert.isTrue(
        yield* taskFolders.removeIfTaskFolder({
          path: gone!.worktree.path,
          force: true,
          projectCommands: "permitted",
        }),
      );
      assert.isFalse(yield* ran("remove-1"));
      assert.isFalse(yield* ran("remove-2"));
      assert.isFalse(yield* fileSystem.exists(gone!.worktree.path));

      // Approved as written now, both run again.
      yield* approveLayoutCommands;
      yield* fileSystem.remove(kept!.worktree.path, { recursive: true });
      yield* run(project, "worktree", "prune");
      yield* taskFolders.restore({
        taskFolder: keptFolder,
        branch: "kept",
        projectCommands: "permitted",
        recreate: () => Effect.die("the layout command rebuilds the folder"),
      });
      assert.isTrue(yield* ran("create-2"));
      yield* taskFolders.remove({
        root: keptFolder.root,
        force: true,
        forget: true,
        projectCommands: "permitted",
      });
      assert.isTrue(yield* ran("remove-2"));
    }),
  ),
);

it.live("leaves an approved layout command unrun for an agent below Full access", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { project, ran, writeLayout, createFor } = yield* layoutProject;
      yield* writeLayout("create-1", "remove-1");
      state.workspaceRoot = project;
      yield* approveLayoutCommands;

      const refused = yield* createFor("one", "agent-below-full-access").pipe(Effect.flip);
      assert.include(refused.detail, "only have run from a thread in Full access");
      assert.isFalse(yield* ran("create-1"));
    }),
  ),
);

it.live(
  "leaves the remove command unrun for a folder whose create command never started, when its record outlives the failed creation",
  () =>
    withState((state) =>
      Effect.gen(function* () {
        const { project, ran, writeLayout, createFor } = yield* layoutProject;
        yield* writeLayout("create-1", "remove-1");
        state.workspaceRoot = project;
        yield* approveLayoutCommands;
        const taskFolders = yield* TaskFolders.TaskFolders;
        const store = yield* TaskFolderStore.TaskFolderStore;

        state.onForget = Effect.fail(
          new TaskFolderError({ operation: "read", detail: "Could not read task folders." }),
        );
        yield* createFor("one", "agent-below-full-access").pipe(Effect.flip);
        delete state.onForget;
        const [left] = yield* store.list;
        assert.isDefined(left);

        // Whoever cleans up after the failed creation may run the project's commands by now.
        yield* taskFolders.remove({
          root: left!.root,
          force: true,
          forget: true,
          projectCommands: "permitted",
        });
        assert.isFalse(yield* ran("remove-1"));
        assert.isFalse(yield* ran("create-1"));
      }),
    ),
);

/**
 * The first request's command holds the project's turn; `second` is cleared when it asks, then
 * waits, and `meanwhile` runs during that wait. The second request's outcome.
 */
const afterWaitingItsTurn = <A, E, R, E1, E2, R2>(
  state: TaskFoldersTestState,
  first: Effect.Effect<unknown, E1, R>,
  second: Effect.Effect<A, E, R>,
  meanwhile: Effect.Effect<unknown, E2, R2>,
) =>
  Effect.gen(function* () {
    const started = yield* Queue.unbounded<void>();
    const approvalRead = yield* Queue.unbounded<void>();
    const finish = yield* Deferred.make<void>();
    state.onLayoutCommand = Queue.offer(started, undefined).pipe(
      Effect.andThen(Deferred.await(finish)),
    );
    state.onApprovalRead = Queue.offer(approvalRead, undefined);

    const holding = yield* first.pipe(Effect.forkScoped);
    yield* Queue.take(started);
    yield* Queue.clear(approvalRead);
    const waiting = yield* second.pipe(Effect.forkScoped);
    yield* Queue.take(approvalRead);
    yield* meanwhile;
    yield* Deferred.succeed(finish, undefined);

    assert.isNotNull(yield* Fiber.join(holding));
    return yield* Fiber.await(waiting);
  });

it.live(
  "leaves a layout command unrun when its approval is withdrawn while it waits its turn",
  () =>
    withState((state) =>
      Effect.gen(function* () {
        const { run, project, ran, writeLayout, createFor } = yield* layoutProject;
        yield* writeLayout("create-1", "remove-1");
        state.workspaceRoot = project;
        yield* approveLayoutCommands;

        const second = yield* afterWaitingItsTurn(
          state,
          createFor("one"),
          createFor("two"),
          revokeCreateCommand,
        );

        const refused = yield* Effect.flip(second);
        assert.include(refused.detail, "nobody has approved as it is written now");
        // Only the first one's command ran: the second made no branch.
        assert.equal(yield* run(project, "branch", "--list", "two"), "");
        // Nothing was laid out for the second, so the project's teardown has nothing to undo.
        assert.isFalse(yield* ran("remove-1"));
      }),
    ),
);

it.live(
  "leaves a layout command unrun when the thread that asked leaves Full access while it waits its turn",
  () =>
    withState((state) =>
      Effect.gen(function* () {
        const { run, project, writeLayout, createFor } = yield* layoutProject;
        yield* writeLayout("create-1", "remove-1");
        state.workspaceRoot = project;
        yield* approveLayoutCommands;
        let asker: TaskFolders.ProjectCommands = "permitted";

        const second = yield* afterWaitingItsTurn(
          state,
          createFor("one"),
          createFor(
            "two",
            Effect.sync(() => asker),
          ),
          Effect.sync(() => {
            asker = "agent-below-full-access";
          }),
        );

        const refused = yield* Effect.flip(second);
        assert.include(refused.detail, "only have run from a thread in Full access");
        assert.equal(yield* run(project, "branch", "--list", "two"), "");
      }),
    ),
);

it.live(
  "keeps a branch that appeared while a layout command waited its turn when the command fails",
  () =>
    withState((state) =>
      Effect.gen(function* () {
        const { fileSystem, path, run, project, createFor } = yield* layoutProject;
        // Lays out the first request's folder and fails for any other branch.
        yield* fileSystem.writeFileString(
          path.join(project, "ciel.json"),
          JSON.stringify({
            worktreeLayout: {
              create: layoutCommand(
                `[ "$CIEL_WORKTREE_BRANCH" = one ] && git worktree add -q -b one "$CIEL_WORKTREE_PROJECT_PATH"`,
                `if %CIEL_WORKTREE_BRANCH%==one (git worktree add -q -b one %CIEL_WORKTREE_PROJECT_PATH%) else (exit 1)`,
              ),
            },
          }),
        );
        state.workspaceRoot = project;
        yield* approveLayoutCommands;

        const second = yield* afterWaitingItsTurn(
          state,
          createFor("one"),
          createFor("two"),
          run(project, "branch", "two"),
        );

        const failed = yield* Effect.flip(second);
        assert.include(failed.detail, "worktree layout command failed");
        assert.include(yield* run(project, "branch", "--list", "two"), "two");
      }),
    ),
);

it.live.each([
  { change: "its approval is withdrawn", detail: "nobody has approved as it is written now" },
  {
    change: "the thread that asked leaves Full access",
    detail: "only have run from a thread in Full access",
  },
])("leaves a layout command unrun when $change while its branches are listed", ({ detail }) =>
  withState((state) =>
    Effect.gen(function* () {
      const { run, project, ran, writeLayout, createFor } = yield* layoutProject;
      yield* writeLayout("create-1", "remove-1");
      state.workspaceRoot = project;
      yield* approveLayoutCommands;
      let asker: TaskFolders.ProjectCommands = "permitted";
      const change = detail.includes("Full access")
        ? Effect.sync(() => {
            asker = "agent-below-full-access";
          })
        : revokeCreateCommand.pipe(Effect.orDie);
      const writes = yield* Effect.context<Effect.Services<typeof revokeCreateCommand>>();
      // The second listing is the one made when the command's turn has come.
      let listings = 0;
      state.onBranchListing = Effect.suspend(() =>
        ++listings === 2 ? change.pipe(Effect.provide(writes)) : Effect.void,
      );

      const refused = yield* createFor(
        "one",
        Effect.sync(() => asker),
      ).pipe(Effect.flip);

      assert.equal(listings, 2);
      assert.include(refused.detail, detail);
      assert.isFalse(yield* ran("create-1"));
      // Nothing was laid out, so the project's teardown has nothing to undo.
      assert.isFalse(yield* ran("remove-1"));
      assert.equal(yield* run(project, "branch", "--list", "one"), "");
    }),
  ),
);

it.live("leaves an approved layout command unrun when policy turns layout commands off", () =>
  withState(
    (state) =>
      Effect.gen(function* () {
        const { project, ran, writeLayout, createFor } = yield* layoutProject;
        yield* writeLayout("create-1", "remove-1");
        state.workspaceRoot = project;
        yield* approveLayoutCommands;

        const refused = yield* createFor("one").pipe(Effect.flip);
        assert.include(
          refused.detail,
          "Example Corp's policy does not allow project worktree layout commands.",
        );
        assert.isFalse(yield* ran("create-1"));
      }),
    {
      schemaVersion: 1,
      organization: "Example Corp",
      limits: { worktreeLayoutCommands: false },
    },
  ),
);

const refused = (_tag: "PermissionDenied" | "Unknown", method: string, path: string) =>
  PlatformError.systemError({ _tag, module: "FileSystem", method, pathOrDescriptor: path });

/** Windows without Developer Mode. `linkError` refuses hard links too, as a second drive does. */
const windowsWithoutSymlinks = (linkError?: PlatformError.PlatformError): TaskFoldersTestHost => ({
  platform: "win32",
  fileSystem: (real) => ({
    ...real,
    symlink: (_target, link) => Effect.fail(refused("PermissionDenied", "symlink", link)),
    link: linkError === undefined ? real.link : () => Effect.fail(linkError),
  }),
});

const wrapperWithFiles = Effect.gen(function* () {
  const { fileSystem, path, tmp, repository } = yield* fixture;
  const shop = path.join(tmp, "shop");
  const api = yield* repository("shop/api");
  yield* fileSystem.makeDirectory(path.join(shop, "notes"));
  yield* fileSystem.writeFileString(path.join(shop, "notes", "todo.md"), "todo\n");
  yield* fileSystem.writeFileString(path.join(shop, "AGENTS.md"), "root rules\n");
  yield* fileSystem.writeFileString(path.join(shop, "RULES.md"), "more rules\n");
  // Removing through a junction would reach these.
  const projectFilesStay = Effect.gen(function* () {
    for (const [file, text] of [
      [path.join(shop, "notes", "todo.md"), "todo\n"],
      [path.join(shop, "AGENTS.md"), "root rules\n"],
      [path.join(shop, "RULES.md"), "more rules\n"],
    ] as const) {
      assert.equal(yield* fileSystem.readFileString(file), text);
    }
  });
  return { shop, api, projectFilesStay, repository };
});

it.live("hard-links files where Windows refuses symlinks, and removes only those links", () =>
  withState(
    (state) =>
      Effect.gen(function* () {
        const { fileSystem, path, isLink } = yield* fixture;
        const { shop, api, projectFilesStay } = yield* wrapperWithFiles;
        state.workspaceRoot = shop;
        state.trackedFolders = tracked(api);
        const { taskFolder } = yield* create("feature", [{ path: api }]);
        const { root } = taskFolder;
        const taskFolders = yield* TaskFolders.TaskFolders;
        const removeTaskFolder = taskFolders.remove({
          root,
          force: false,
          forget: true,
          projectCommands: "permitted",
        });

        assert.isTrue(yield* isLink(path.join(root, "notes")));
        assert.isFalse(yield* isLink(path.join(root, "AGENTS.md")));
        assert.isTrue(
          yield* isSameFile(fileSystem, path.join(root, "AGENTS.md"), path.join(shop, "AGENTS.md")),
        );

        // Saved as a new file, even with the same text, it is the thread's own.
        yield* fileSystem.remove(path.join(root, "RULES.md"));
        yield* fileSystem.writeFileString(path.join(root, "RULES.md"), "more rules\n");
        const first = yield* removeTaskFolder;
        assert.deepEqual(first.kept, [
          { path: root, reason: "has files that are not links to the project's current files" },
        ]);
        assert.isTrue(yield* fileSystem.exists(path.join(root, "RULES.md")));

        yield* fileSystem.remove(path.join(root, "RULES.md"));
        const second = yield* removeTaskFolder;
        assert.deepEqual(second.kept, []);
        assert.isFalse(yield* fileSystem.exists(root));
        yield* projectFilesStay;
      }),
    undefined,
    windowsWithoutSymlinks(),
  ),
);

it.live.skipIf(!symlinksSupported)(
  "keeps a hard link off Windows, where this service never makes one",
  () =>
    withState(
      (state) =>
        Effect.gen(function* () {
          const { fileSystem, path, isLink } = yield* fixture;
          const { shop, api } = yield* wrapperWithFiles;
          state.workspaceRoot = shop;
          state.trackedFolders = tracked(api);
          const { taskFolder } = yield* create("feature", [{ path: api }]);
          const { root } = taskFolder;
          yield* fileSystem.remove(path.join(root, "AGENTS.md"));
          yield* fileSystem.link(path.join(shop, "AGENTS.md"), path.join(root, "AGENTS.md"));

          const removal = yield* (yield* TaskFolders.TaskFolders).remove({
            root,
            force: false,
            forget: true,
            projectCommands: "permitted",
          });
          assert.deepEqual(removal.kept, [
            { path: root, reason: "has files that exist only in this folder" },
          ]);
          assert.isTrue(yield* fileSystem.exists(path.join(root, "AGENTS.md")));
          // A folder that stays keeps its links.
          assert.isTrue(yield* isLink(path.join(root, "notes")));
          assert.isTrue(yield* isLink(path.join(root, "RULES.md")));
        }),
      undefined,
      // The host is fixed, so the test means the same when the suite runs on Windows.
      { platform: "linux", fileSystem: (real) => real },
    ),
);

it.live("keeps a hard link beside a Git project's worktree off Windows", () =>
  withState(
    (state) =>
      Effect.gen(function* () {
        const { fileSystem, path, repository } = yield* fixture;
        const ctx = yield* repository("x/ctx");
        const app = yield* repository("x/app");
        const notes = path.join(path.dirname(ctx), "notes.md");
        yield* fileSystem.writeFileString(notes, "notes\n");
        state.workspaceRoot = ctx;
        state.trackedFolders = tracked(app);
        const { taskFolder } = yield* create("feature", [{ path: app }]);
        const { root } = taskFolder;
        // Outside the project's folder, so only the cleanup of the task folder's root sees it.
        yield* fileSystem.link(notes, path.join(root, "notes.md"));

        const removal = yield* (yield* TaskFolders.TaskFolders).remove({
          root,
          force: false,
          forget: true,
          projectCommands: "permitted",
        });
        assert.deepEqual(
          removal.kept.map((entry) => entry.path),
          [root],
        );
        assert.isTrue(yield* fileSystem.exists(path.join(root, "notes.md")));
      }),
    undefined,
    { platform: "linux", fileSystem: (real) => real },
  ),
);

it.live("fails the thread when Windows refuses a folder's junction too", () =>
  withState(
    (state) =>
      Effect.gen(function* () {
        const { shop, api } = yield* wrapperWithFiles;
        state.workspaceRoot = shop;
        state.trackedFolders = tracked(api);

        const error = yield* create("feature", [{ path: api }]).pipe(Effect.flip);
        assert.include(error.detail, "junction:");
      }),
    undefined,
    {
      platform: "win32",
      fileSystem: (real) => ({
        ...real,
        // A file takes the folder's place first, so the junction fails after the refused symlink.
        symlink: (target, link) =>
          (target.endsWith("notes") ? real.writeFileString(link, "") : Effect.void).pipe(
            Effect.andThen(Effect.fail(refused("PermissionDenied", "symlink", link))),
          ),
      }),
    },
  ),
);

it.live.skipIf(!symlinksSupported)(
  "gives the error as the reason when it stops the removal of links",
  () => {
    const locked = refused("Unknown", "remove", "RULES.md");
    return withState(
      (state) =>
        Effect.gen(function* () {
          const { fileSystem, path } = yield* fixture;
          const { shop, api } = yield* wrapperWithFiles;
          state.workspaceRoot = shop;
          state.trackedFolders = tracked(api);
          const { taskFolder } = yield* create("feature", [{ path: api }]);

          const removal = yield* (yield* TaskFolders.TaskFolders).remove({
            root: taskFolder.root,
            force: false,
            forget: true,
            projectCommands: "permitted",
          });
          assert.deepEqual(removal.kept, [{ path: taskFolder.root, reason: locked.message }]);
          assert.isTrue(yield* fileSystem.exists(path.join(taskFolder.root, "RULES.md")));
        }),
      undefined,
      {
        platform: "linux",
        fileSystem: (real) => ({
          ...real,
          // A file another program holds open.
          remove: (target, options) =>
            target.endsWith("RULES.md") ? Effect.fail(locked) : real.remove(target, options),
        }),
      },
    );
  },
);

it.live("starts without a file Windows cannot link from another drive", () => {
  const otherDrive = refused("Unknown", "link", "AGENTS.md");
  return withState(
    (state) =>
      Effect.gen(function* () {
        const { fileSystem, path, isLink } = yield* fixture;
        const { shop, api } = yield* wrapperWithFiles;
        state.workspaceRoot = shop;
        state.trackedFolders = tracked(api);
        const warnings: Array<unknown> = [];
        const { taskFolder } = yield* create("feature", [{ path: api }]).pipe(
          Effect.provide(
            Logger.layer(
              [
                Logger.make((entry) => {
                  if (entry.logLevel === "Warn") warnings.push(entry.message);
                }),
              ],
              { mergeWithExisting: false },
            ),
          ),
        );

        assert.isFalse(yield* fileSystem.exists(path.join(taskFolder.root, "AGENTS.md")));
        assert.isFalse(yield* fileSystem.exists(path.join(taskFolder.root, "RULES.md")));
        assert.isTrue(yield* isLink(path.join(taskFolder.root, "notes")));
        assert.sameDeepMembers(
          warnings,
          ["AGENTS.md", "RULES.md"].map((name) => [
            `${path.join(shop, name)} is missing from the task folder because Windows refused to link it. Turning on Developer Mode, or keeping the project on the same drive as Ciel's worktrees, fixes it.`,
            { link: path.join(taskFolder.root, name), error: otherDrive },
          ]),
        );
      }),
    undefined,
    windowsWithoutSymlinks(otherDrive),
  );
});

it.live("brings a folder's junction back when adding its repository fails on Windows", () =>
  withState(
    (state) =>
      Effect.gen(function* () {
        const { fileSystem, path, run } = yield* fixture;
        const { shop, api } = yield* wrapperWithFiles;
        const unborn = path.join(shop, "unborn");
        yield* fileSystem.makeDirectory(unborn);
        state.workspaceRoot = shop;
        state.trackedFolders = tracked(api, unborn);
        const { taskFolder } = yield* create("feature", [{ path: api }]);
        state.thread = { worktreePath: taskFolder.root, branch: "feature" };

        // A repository with no commit gets no worktree, and the link it stood behind comes back.
        yield* run(unborn, "init", "-b", "main");
        yield* (yield* TaskFolders.TaskFolders)
          .addRepository({ threadId, repositoryPath: unborn })
          .pipe(Effect.flip);
        assert.equal(
          path.resolve(yield* fileSystem.readLink(path.join(taskFolder.root, "unborn"))),
          unborn,
        );
      }),
    undefined,
    windowsWithoutSymlinks(),
  ),
);

it.live("adds a repository below a link whose target differs in letter case on Windows", () => {
  const windows = windowsWithoutSymlinks();
  return withState(
    (state) =>
      Effect.gen(function* () {
        const { fileSystem, path, run } = yield* fixture;
        const { shop, api, repository } = yield* wrapperWithFiles;
        state.workspaceRoot = shop;
        state.trackedFolders = tracked(api);
        const { taskFolder } = yield* create("feature", [{ path: api }]);
        state.thread = { worktreePath: taskFolder.root, branch: "feature" };
        const late = yield* repository("shop/notes/late");

        yield* (yield* TaskFolders.TaskFolders).addRepository({ threadId, repositoryPath: late });
        assert.equal(
          yield* run(
            path.join(taskFolder.root, "notes", "late"),
            "symbolic-ref",
            "--short",
            "HEAD",
          ),
          "feature",
        );
        assert.isTrue(yield* fileSystem.exists(path.join(taskFolder.root, "notes", "todo.md")));
      }),
    undefined,
    {
      ...windows,
      // Ciel writes a link's target as the project root plus the names on disk. Here the disk
      // spells the folder NOTES, the tracked path spells it notes, and the volume ignores case.
      fileSystem: (real) => ({
        ...windows.fileSystem(real),
        readLink: (target) =>
          real.readLink(target).pipe(Effect.map((link) => link.replace(/notes$/, "NOTES"))),
        stat: (target) => real.stat(target.replace(/NOTES$/, "notes")),
      }),
    },
  );
});

// NOTES beside notes needs a case-sensitive file system, which a Windows host's temp folder is not.
it.live.skipIf(HostProcess.Platform.defaultValue() === "win32" || !symlinksSupported)(
  "refuses a link to another folder that differs only in letter case on Windows",
  () =>
    withState(
      (state) =>
        Effect.gen(function* () {
          const { fileSystem, path } = yield* fixture;
          const { shop, api, repository } = yield* wrapperWithFiles;
          state.workspaceRoot = shop;
          state.trackedFolders = tracked(api);
          const { taskFolder } = yield* create("feature", [{ path: api }]);
          state.thread = { worktreePath: taskFolder.root, branch: "feature" };
          const late = yield* repository("shop/notes/late");
          // A folder can be case-sensitive on Windows, so NOTES is a folder of its own.
          const other = path.join(shop, "NOTES");
          yield* fileSystem.makeDirectory(other);
          yield* fileSystem.remove(path.join(taskFolder.root, "notes"));
          yield* fileSystem.symlink(other, path.join(taskFolder.root, "notes"));

          const error = yield* (yield* TaskFolders.TaskFolders)
            .addRepository({ threadId, repositoryPath: late })
            .pipe(Effect.flip);
          assert.include(error.detail, "already holds files");
          assert.equal(yield* fileSystem.readLink(path.join(taskFolder.root, "notes")), other);
        }),
      undefined,
      windowsWithoutSymlinks(),
    ),
);

it.live("runs a layout command that quotes a path with a space", () =>
  withState((state) =>
    Effect.gen(function* () {
      const { fileSystem, path, run, repository } = yield* fixture;
      const project = yield* repository("project");
      // The command runs in the project folder.
      const create =
        HostProcess.Platform.defaultValue() === "win32"
          ? `type nul > "ran marker" && git worktree add -q -b "%CIEL_WORKTREE_BRANCH%" "%CIEL_WORKTREE_PROJECT_PATH%"`
          : `touch "ran marker" && git worktree add -q -b "$CIEL_WORKTREE_BRANCH" "$CIEL_WORKTREE_PROJECT_PATH"`;
      yield* fileSystem.writeFileString(
        path.join(project, "ciel.json"),
        JSON.stringify({ worktreeLayout: { create } }),
      );
      state.workspaceRoot = project;
      yield* approveLayoutCommands;

      const created = yield* (yield* TaskFolders.TaskFolders).createForProjectFolder(
        { cwd: project, refName: "main", newRefName: "quoted", path: null },
        { projectCommands: "permitted" },
      );

      assert.isTrue(yield* fileSystem.exists(path.join(project, "ran marker")));
      assert.isNotNull(created);
      assert.equal(yield* run(created!.worktree.path, "symbolic-ref", "--short", "HEAD"), "quoted");
    }),
  ),
);
