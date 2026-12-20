import { RegistryContext } from "@effect/atom-react";
import {
  type DesktopSshHostKeyPromptRequest,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type AgentSessionProjectCandidate,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render, stubGlobal } from "../../../test/render";

type SessionResult = AsyncResult.AsyncResult<AuthSessionState, Error>;
type Project = { id: ProjectId; environmentId: EnvironmentId; workspaceRoot: string };
type CreateProjectInput = {
  environmentId: EnvironmentId;
  input: { projectId: ProjectId; workspaceRoot: string };
};
const state = vi.hoisted(() => ({
  sessions: new Map<string, unknown>(),
  projects: null as unknown,
  providers: null as unknown,
  config: null as unknown,
  candidates: null as unknown,
  // Machines besides the primary, each with its own scan result.
  otherMachines: [] as Array<{
    environmentId: string;
    phase: string;
    pending?: boolean;
    candidates: unknown[];
  }>,
  createProject: vi.fn(),
  importThreads: vi.fn(),
  refreshProviders: vi.fn(),
  completeOnboarding: vi.fn(),
  onDone: vi.fn(),
  scan: vi.fn(),
  refreshScan: vi.fn(),
  waitForProject: vi.fn(),
  scanError: null as string | null,
  scanPending: false,
  runningTerminalIds: null as unknown,
  openTerminal: vi.fn(),
  writeTerminal: vi.fn(),
  closeTerminal: vi.fn(),
}));

vi.mock(import("@t3tools/client-runtime/state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    createEnvironmentSessionAtoms: ((runtime: never) => ({
      ...actual.createEnvironmentSessionAtoms(runtime),
      sessionStateAtom: (id: EnvironmentId) => state.sessions.get(id),
    })) as never,
  };
});
vi.mock(import("../../onboarding/firstRun"), async (original) => ({
  ...(await original()),
  completeOnboarding: state.completeOnboarding,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({
    environments: [{ environmentId: "primary", phase: "connected" }, ...state.otherMachines].map(
      ({ environmentId, phase }) => ({
        environmentId,
        label: environmentId,
        serverConfig: null,
        connection: { phase, error: null, traceId: null },
      }),
    ),
  })) as never,
  usePrimaryEnvironmentId: (() => "primary") as never,
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => state.providers) as never,
      configValueAtom: (() => state.config) as never,
      refreshProviders: "refreshProviders" as never,
    },
  };
});
vi.mock(import("../../state/entities"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useProjects: (() => useAtomValue(state.projects as Atom.Atom<Project[]>)) as never,
    readProjects: (() => appAtomRegistry.get(state.projects as Atom.Atom<Project[]>)) as never,
    waitForProject: ((ref: unknown) => state.waitForProject(ref)) as never,
  };
});
vi.mock(import("../../state/projects"), async (original) => ({
  ...(await original()),
  projectEnvironment: { create: "createProject" } as never,
}));
vi.mock(import("../../state/agentSessions"), async (original) => ({
  ...(await original()),
  agentSessionImport: "importThreads" as never,
}));
vi.mock(import("../../onboarding/useProjectScans"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useProjectScans: (ids: readonly EnvironmentId[]) => {
      const candidates = useAtomValue(
        state.candidates as Atom.Atom<AgentSessionProjectCandidate[]>,
      );
      return ids.map((environmentId) => {
        state.scan({ environmentId });
        const machine = state.otherMachines.find((other) => other.environmentId === environmentId);
        const pending = machine?.pending ?? state.scanPending;
        return {
          environmentId,
          data: (pending
            ? null
            : { candidates: machine?.candidates ?? candidates, truncated: false }) as never,
          isPending: pending,
          error: state.scanError,
          refresh: state.refreshScan,
        };
      });
    },
  };
});
vi.mock(import("../../state/terminal"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    terminalEnvironment: {
      ...actual.terminalEnvironment,
      open: "openTerminal",
      write: "writeTerminal",
      close: "closeTerminal",
    } as never,
  };
});
vi.mock(import("../../state/terminalSessions"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useThreadRunningTerminalIds: (() =>
      useAtomValue(state.runningTerminalIds as Atom.Atom<ReadonlyArray<string>>)) as never,
  };
});
vi.mock(import("../ThreadTerminalDrawer"), async (original) => ({
  ...(await original()),
  TerminalViewport: () => <div />,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((
    command:
      | "createProject"
      | "importThreads"
      | "refreshProviders"
      | "openTerminal"
      | "writeTerminal"
      | "closeTerminal",
  ) => state[command]) as never,
}));

import {
  SshHostKeyPromptDialog,
  startSshHostKeyPromptQueue,
} from "../desktop/SshHostKeyPromptDialog";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { toastManager } from "../ui/toast";
import { WelcomePage } from "./WelcomePage";

const primaryId = EnvironmentId.make("primary");
const readyClaude: ServerProvider = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};
const permissionMessage = "This connection cannot import projects or thread history.";

function session(scopes: ReadonlyArray<AuthEnvironmentScope>): AuthSessionState {
  return {
    authenticated: true,
    scopes: [AuthOrchestrationReadScope, ...scopes],
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: "t3_session",
    },
  };
}

function sessionAtom(environmentId: EnvironmentId) {
  return state.sessions.get(environmentId) as Atom.Writable<SessionResult>;
}

function projectsAtom() {
  return state.projects as Atom.Writable<ReadonlyArray<Project>>;
}

function candidatesAtom() {
  return state.candidates as Atom.Writable<ReadonlyArray<AgentSessionProjectCandidate>>;
}

function setGrant(environmentId: EnvironmentId, allowed: boolean) {
  appAtomRegistry.set(
    sessionAtom(environmentId),
    AsyncResult.success(session(allowed ? [AuthOrchestrationOperateScope] : [])),
  );
}

// Default selection only picks recently active projects, so pin "now".
const NOW = Date.parse("2026-01-01T00:00:00.000Z");

function candidate(
  path: string,
  overrides: Partial<AgentSessionProjectCandidate> = {},
): AgentSessionProjectCandidate {
  return {
    path,
    title: path.split("/").at(-1)!,
    sources: ["codex"],
    threadCount: 10,
    lastActiveAt: new Date(NOW - 60_000).toISOString(),
    alreadyImported: false,
    ...overrides,
  };
}

function recordProject({ environmentId, input }: CreateProjectInput) {
  appAtomRegistry.set(projectsAtom(), [
    ...appAtomRegistry.get(projectsAtom()),
    { id: input.projectId, environmentId, workspaceRoot: input.workspaceRoot },
  ]);
  return AsyncResult.success(undefined);
}

// Resolves once the project reaches the mocked projects atom; the real helper's timeout is
// replaced per test with a rejection.
function waitForRecordedProject(ref: { environmentId: EnvironmentId; projectId: string }) {
  const find = () =>
    appAtomRegistry
      .get(projectsAtom())
      .find(
        (project) => project.id === ref.projectId && project.environmentId === ref.environmentId,
      );
  return new Promise<Project>((resolve) => {
    const current = find();
    if (current) return resolve(current);
    const unsubscribe = appAtomRegistry.subscribe(projectsAtom(), () => {
      const project = find();
      if (!project) return;
      unsubscribe();
      resolve(project);
    });
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function pageText() {
  return document.body.textContent ?? "";
}

function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

async function click(label: string) {
  const target = button(label);
  expect(target.disabled).toBe(false);
  await act(async () => target.click());
}

async function mountWelcome() {
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <WelcomePage environmentId={primaryId} onDone={state.onDone} />
    </RegistryContext.Provider>,
  );
}

// The project controls are on the third page, after the agents and the machines.
async function mountWelcomeOnProjects() {
  const screen = await mountWelcome();
  await click("Continue");
  await vi.waitFor(() => button("Skip for now"));
  await click("Skip for now");
  await vi.waitFor(() => expect(pageText()).toContain("Add your first project"));
  return screen;
}

// The mocked modules read `state`, so every test starts by replacing all of it.
// Returns the clock spy so each test can `using` it; the spy would otherwise outlive the test.
function setup() {
  const now = vi.spyOn(Date, "now").mockReturnValue(NOW);
  state.sessions.clear();
  for (const id of [primaryId]) {
    state.sessions.set(
      id,
      Atom.make<SessionResult>(AsyncResult.success(session([AuthOrchestrationOperateScope]))).pipe(
        Atom.keepAlive,
      ),
    );
  }
  state.otherMachines = [];
  state.projects = Atom.make<ReadonlyArray<Project>>([]).pipe(Atom.keepAlive);
  state.providers = Atom.make<ReadonlyArray<ServerProvider>>([readyClaude]).pipe(Atom.keepAlive);
  state.config = Atom.make(null).pipe(Atom.keepAlive);
  state.candidates = Atom.make<ReadonlyArray<AgentSessionProjectCandidate>>([
    candidate("/projects/first"),
    candidate("/projects/second"),
  ]).pipe(Atom.keepAlive);
  state.createProject
    .mockReset()
    .mockImplementation(async (input: CreateProjectInput) => recordProject(input));
  state.importThreads
    .mockReset()
    .mockResolvedValue(AsyncResult.success({ importedCount: 1, skippedCount: 0 }));
  state.refreshProviders.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.completeOnboarding.mockReset().mockResolvedValue(undefined);
  state.onDone.mockReset();
  state.scan.mockReset();
  state.refreshScan.mockReset();
  state.waitForProject.mockReset().mockImplementation(waitForRecordedProject);
  state.scanError = null;
  state.scanPending = false;
  state.runningTerminalIds = Atom.make<ReadonlyArray<string>>([]).pipe(Atom.keepAlive);
  for (const command of [state.openTerminal, state.writeTerminal, state.closeTerminal]) {
    command.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  }
  localStorage.removeItem("ciel:welcome-unfinished-imports");
  return now;
}

it("rechecks after project creation and can retry its history without recreating the project", async () => {
  using _now = setup();
  const creation = deferred<void>();
  state.createProject.mockImplementationOnce(async (input: CreateProjectInput) => {
    await creation.promise;
    return recordProject(input);
  });
  await using _screen = await mountWelcomeOnProjects();
  await click("Import 2 projects and start");
  expect(state.createProject).toHaveBeenCalledOnce();
  await act(async () => {
    setGrant(primaryId, false);
    creation.resolve();
    await creation.promise;
  });
  expect(state.importThreads).not.toHaveBeenCalled();
  expect(state.createProject).toHaveBeenCalledOnce();
  expect(state.onDone).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(pageText()).toContain(permissionMessage));

  await act(async () => setGrant(primaryId, true));
  // The first project exists now, but its history is still to import.
  await click("Import 2 projects and start");
  expect(state.createProject).toHaveBeenCalledTimes(2);
  expect(state.importThreads).toHaveBeenCalledTimes(2);
  expect(state.onDone).toHaveBeenCalledOnce();
});

it("adds T3 Code's projects with their folders and imports no history for them", async () => {
  using _now = setup();
  const trackedFolders = [{ path: "/projects/docs", name: "Docs" }];
  const t3Code = (archived: boolean) => ({
    sources: [],
    threadCount: 0,
    lastActiveAt: null,
    t3Code: { archived, trackedFolders: archived ? [] : trackedFolders },
  });
  appAtomRegistry.set(candidatesAtom(), [
    candidate("/projects/kept", t3Code(false)),
    candidate("/projects/archived", t3Code(true)),
  ]);
  await using _screen = await mountWelcomeOnProjects();
  await click("Import 1 project and start");
  expect(state.createProject).toHaveBeenCalledOnce();
  expect(state.createProject.mock.calls[0]?.[0]).toMatchObject({
    input: { workspaceRoot: "/projects/kept", trackedFolders },
  });
  expect(state.importThreads).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
});

const ciel = {
  canonicalKey: "github.com/acme/ciel",
  locator: {
    source: "git-remote" as const,
    remoteName: "origin",
    remoteUrl: "git@github.com:acme/ciel",
  },
};
const t3Only = {
  sources: [],
  threadCount: 0,
  lastActiveAt: null,
  t3Code: { archived: false, trackedFolders: [] },
};

function grantSessions(grants: ReadonlyArray<readonly [string, boolean]>) {
  for (const [id, allowed] of grants) {
    state.sessions.set(
      id,
      Atom.make<SessionResult>(
        AsyncResult.success(session(allowed ? [AuthOrchestrationOperateScope] : [])),
      ).pipe(Atom.keepAlive),
    );
  }
}

// The machines join once the page is on its projects step, which is all they are mocked for.
async function connectMachines(machines: typeof state.otherMachines) {
  state.otherMachines = machines;
  await act(async () =>
    appAtomRegistry.set(candidatesAtom(), [...appAtomRegistry.get(candidatesAtom())]),
  );
}

function createdProjects() {
  return state.createProject.mock.calls.map(([call]: ReadonlyArray<CreateProjectInput>) => [
    call?.environmentId,
    call?.input.workspaceRoot,
  ]);
}

it("imports every connected machine's projects, each on its own machine, counting a repository once", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), [
    candidate("C:/Users/me/Ciel", { repositoryIdentity: ciel }),
  ]);
  grantSessions([
    ["server", true],
    ["viewer", false],
    ["slow", true],
  ]);
  await using _screen = await mountWelcomeOnProjects();
  await connectMachines([
    {
      environmentId: "server",
      phase: "connected",
      candidates: [
        candidate("/home/me/Ciel", { ...t3Only, repositoryIdentity: ciel }),
        candidate("/home/me/project-2", { ...t3Only, repositoryIdentity: ciel }),
        candidate("/home/me/notes", { ...t3Only, repositoryIdentity: null }),
      ],
    },
    { environmentId: "viewer", phase: "connected", candidates: [candidate("/viewer/app")] },
    { environmentId: "laptop", phase: "offline", candidates: [candidate("/laptop/app")] },
    { environmentId: "slow", phase: "connected", pending: true, candidates: [] },
  ]);
  await vi.waitFor(() =>
    expect(pageText()).toContain("This connection cannot import projects from viewer."),
  );
  expect(state.scan).toHaveBeenCalledWith({ environmentId: "server" });
  expect(state.scan).not.toHaveBeenCalledWith({ environmentId: "laptop" });
  // Start waits for every machine, so it never imports only some of them.
  expect(pageText()).toContain("Checking slow…");
  expect(button("Import 2 projects and start").disabled).toBe(true);

  await connectMachines(state.otherMachines.map((machine) => ({ ...machine, pending: false })));
  await click("Import 2 projects and start");
  expect(createdProjects()).toEqual([
    ["primary", "C:/Users/me/Ciel"],
    ["server", "/home/me/Ciel"],
    ["server", "/home/me/project-2"],
    ["server", "/home/me/notes"],
  ]);
  expect(state.importThreads).toHaveBeenCalledOnce();
  expect(state.importThreads.mock.calls[0]?.[0]).toMatchObject({ environmentId: "primary" });
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
});

it("keeps importing on the other machines when one loses access, and picks it up on retry", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), [candidate("/projects/app")]);
  grantSessions([["server", true]]);
  await using _screen = await mountWelcomeOnProjects();
  await connectMachines([
    {
      environmentId: "server",
      phase: "connected",
      candidates: [candidate("/home/me/notes", t3Only)],
    },
  ]);
  state.createProject.mockImplementationOnce(async (input: CreateProjectInput) => {
    setGrant(EnvironmentId.make("server"), false);
    return recordProject(input);
  });

  await click("Import 2 projects and start");
  expect(createdProjects()).toEqual([["primary", "/projects/app"]]);
  expect(state.importThreads).toHaveBeenCalledOnce();
  expect(state.onDone).not.toHaveBeenCalled();

  await act(async () => setGrant(EnvironmentId.make("server"), true));
  await click("Import 1 project and start");
  expect(createdProjects()).toEqual([
    ["primary", "/projects/app"],
    ["server", "/home/me/notes"],
  ]);
  expect(state.importThreads).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
});

it("says a project could not be added without blaming the history that imported", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), [
    candidate("/projects/first"),
    candidate("/projects/t3-only", {
      sources: [],
      threadCount: 0,
      t3Code: { archived: false, trackedFolders: [] },
    }),
  ]);
  state.createProject
    .mockImplementationOnce(async (input: CreateProjectInput) => recordProject(input))
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("folder is gone"))));
  await using _screen = await mountWelcomeOnProjects();
  using toastAdd = vi.spyOn(toastManager, "add");

  await click("Import 2 projects and start");
  await vi.waitFor(() =>
    expect(toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Not everything was imported",
        description: "1 project could not be added.",
      }),
    ),
  );
});

it("completes accepted imports when permission is revoked after the final server write", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), [candidate("/projects/first")]);
  const imported = deferred<{ importedCount: number; skippedCount: number }>();
  state.importThreads.mockImplementationOnce(async () =>
    AsyncResult.success(await imported.promise),
  );
  await using _screen = await mountWelcomeOnProjects();
  await click("Import 1 project and start");
  await act(async () => {
    setGrant(primaryId, false);
    imported.resolve({ importedCount: 1, skippedCount: 0 });
    await imported.promise;
  });
  expect(state.createProject).toHaveBeenCalledOnce();
  expect(state.importThreads).toHaveBeenCalledOnce();
  expect(state.completeOnboarding).toHaveBeenCalledOnce();
  expect(state.onDone).toHaveBeenCalledOnce();
});

it("finishes setup without landing when the imported project never reaches the client", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), [candidate("/projects/first")]);
  // The server accepts the project, but it never shows up in the client's projects.
  state.createProject.mockResolvedValue(AsyncResult.success(undefined));
  state.waitForProject.mockRejectedValue(new Error("The project did not appear."));
  state.completeOnboarding.mockRejectedValueOnce(new Error("offline"));
  await using _screen = await mountWelcomeOnProjects();
  using toastAdd = vi.spyOn(toastManager, "add");

  await click("Import 1 project and start");
  await vi.waitFor(() => expect(state.completeOnboarding).toHaveBeenCalledOnce());
  // A failed completion hands the step back instead of leaving it importing.
  await vi.waitFor(() => expect(button("Import 1 project and start").disabled).toBe(false));
  expect(state.onDone).not.toHaveBeenCalled();

  await click("Import 1 project and start");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.onDone).toHaveBeenCalledWith(undefined);
  // The retry skips the project it already imported, but still counts its thread.
  await vi.waitFor(() =>
    expect(toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", title: "Imported 1 thread" }),
    ),
  );
});

it("waits for a ready agent to continue, and continuing without one still finishes setup", async () => {
  using _now = setup();
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, []);
  await using _screen = await mountWelcome();
  expect(button("Continue").disabled).toBe(true);

  await click("Continue without an agent");
  await vi.waitFor(() => button("Skip for now"));
  await click("Skip for now");
  await vi.waitFor(() => button("Import 2 projects and start"));
  await click("Import 2 projects and start");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.createProject).toHaveBeenCalledTimes(2);
});

it("blocks leaving the page until the imported projects have landed", async () => {
  using _now = setup();
  const creation = deferred<void>();
  state.createProject.mockImplementationOnce(async (input: CreateProjectInput) => {
    await creation.promise;
    return recordProject(input);
  });
  const landing = deferred<void>();
  state.waitForProject.mockImplementation(
    async (ref: { environmentId: EnvironmentId; projectId: string }) => {
      await landing.promise;
      return waitForRecordedProject(ref);
    },
  );
  await using screen = await mountWelcomeOnProjects();
  await click("Import 2 projects and start");

  // A blocked navigation never settles, so it is not awaited.
  const leave = () =>
    act(async () => {
      void screen.router?.navigate({ to: "/settings" });
    });
  await leave();
  await act(async () => {
    creation.resolve();
    await creation.promise;
  });
  await vi.waitFor(() => expect(state.waitForProject).toHaveBeenCalledOnce());
  await leave();
  expect(screen.router?.state.location.pathname).toBe("/");

  const saved = deferred<void>();
  state.completeOnboarding.mockImplementationOnce(() => saved.promise);
  await act(async () => {
    landing.resolve();
    await landing.promise;
  });
  await vi.waitFor(() => expect(state.completeOnboarding).toHaveBeenCalledOnce());
  await leave();
  expect(screen.router?.state.location.pathname).toBe("/");

  await act(async () => {
    saved.resolve();
    await saved.promise;
  });
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(screen.router?.state.location.pathname).toBe("/");
  expect(state.createProject).toHaveBeenCalledTimes(2);
});

it("stays busy while setup saves after an import with nothing to open", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), [candidate("/projects/first")]);
  state.importThreads.mockResolvedValue(AsyncResult.success({ importedCount: 0, skippedCount: 1 }));
  const saved = deferred<void>();
  state.completeOnboarding.mockImplementationOnce(() => saved.promise);
  await using _screen = await mountWelcomeOnProjects();

  await click("Import 1 project and start");
  await vi.waitFor(() => expect(state.completeOnboarding).toHaveBeenCalledOnce());
  expect(button("Importingâ€¦").disabled).toBe(true);
  await act(async () => {
    saved.resolve();
    await saved.promise;
  });
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.createProject).toHaveBeenCalledOnce();
});

it("imports only the projects that are not in Ciel yet", async () => {
  using _now = setup();
  const existing = ProjectId.make("existing");
  const justAdded = ProjectId.make("just-added");
  appAtomRegistry.set(projectsAtom(), [
    { id: existing, environmentId: primaryId, workspaceRoot: "/projects/first" },
    // Added a moment ago, so the cached scan does not know it exists yet.
    { id: justAdded, environmentId: primaryId, workspaceRoot: "/projects/second" },
  ]);
  appAtomRegistry.set(candidatesAtom(), [
    candidate("/projects/first", { alreadyImported: true, projectId: existing }),
    candidate("/projects/second"),
    candidate("/projects/third"),
  ]);
  await using _screen = await mountWelcomeOnProjects();
  await click("Import 1 project and start");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.createProject).toHaveBeenCalledOnce();
  expect(state.createProject.mock.calls[0]?.[0]).toMatchObject({
    input: { workspaceRoot: "/projects/third" },
  });
});

it("brings only what the checked sources hold for a folder they share", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), [
    candidate("/projects/shared", {
      title: "Shop in T3 Code",
      sources: ["claudeAgent", "codex"],
      t3Code: { archived: false, trackedFolders: [{ path: "/projects/docs", name: "Docs" }] },
    }),
  ]);
  await using _screen = await mountWelcomeOnProjects();
  const box = (source: string) =>
    document.querySelector<HTMLElement>(`[role="checkbox"][aria-label="Import from ${source}"]`);
  await act(async () => box("T3 Code")?.click());
  await act(async () => box("Codex")?.click());

  await click("Import 1 project and start");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  const created = state.createProject.mock.calls[0]?.[0] as CreateProjectInput;
  expect(created.input).toMatchObject({ title: "shared", workspaceRoot: "/projects/shared" });
  expect(created.input).not.toHaveProperty("trackedFolders");
  expect(state.importThreads.mock.calls[0]?.[0]).toMatchObject({
    input: { sources: ["claudeAgent"] },
  });
});

it("picks up an import a quit cut short when the page opens again", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), [candidate("/projects/first")]);
  state.importThreads.mockImplementationOnce(() => new Promise(() => undefined));
  {
    await using _first = await mountWelcomeOnProjects();
    await click("Import 1 project and start");
    await vi.waitFor(() => expect(state.importThreads).toHaveBeenCalledOnce());
  }
  // The app quit during the project's history; the project itself exists now.
  const [first] = appAtomRegistry.get(projectsAtom());
  appAtomRegistry.set(candidatesAtom(), [
    candidate("/projects/first", { alreadyImported: true, projectId: first!.id }),
  ]);
  await using _second = await mountWelcomeOnProjects();
  await click("Import 1 project and start");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.createProject).toHaveBeenCalledOnce();
  expect(state.importThreads).toHaveBeenCalledTimes(2);
});

it("leaves an unchecked source's projects out and offers no box for a source with none", async () => {
  using _now = setup();
  appAtomRegistry.set(candidatesAtom(), [
    candidate("/projects/t3", {
      sources: [],
      threadCount: 0,
      lastActiveAt: null,
      t3Code: { archived: false, trackedFolders: [] },
    }),
    candidate("/projects/codex"),
  ]);
  await using _screen = await mountWelcomeOnProjects();
  const box = (source: string) =>
    document.querySelector<HTMLElement>(`[role="checkbox"][aria-label="Import from ${source}"]`);
  expect(box("Claude Code")).toBeNull();
  expect(pageText()).toContain("No projects found");

  await act(async () => box("Codex")?.click());
  await click("Import 1 project and start");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.createProject).toHaveBeenCalledOnce();
  expect(state.createProject.mock.calls[0]?.[0]).toMatchObject({
    input: { workspaceRoot: "/projects/t3" },
  });
});

it("keeps the project controls when a later scan fails", async () => {
  using _now = setup();
  await using _screen = await mountWelcomeOnProjects();
  state.scanError = "The scan timed out.";
  await act(async () =>
    appAtomRegistry.set(candidatesAtom(), [...appAtomRegistry.get(candidatesAtom())]),
  );
  await vi.waitFor(() => expect(pageText()).toContain("Could not check projects."));
  expect(button("Import 2 projects and start").disabled).toBe(false);
  expect(button("Retry").disabled).toBe(false);
});

it("offers Update for a signed-in agent whose version is broken, and keeps Continue off", async () => {
  using _now = setup();
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, [
    {
      ...readyClaude,
      compatibilityAdvisory: {
        status: "broken",
        message: "Update Claude Code to 2.0 or later.",
        recommendedVersion: "2.0.0",
        recommendedRange: null,
      },
    },
  ]);
  await using _screen = await mountWelcome();
  await vi.waitFor(() => expect(pageText()).toContain("Update Claude Code to 2.0 or later."));
  const update = [...document.querySelectorAll("a")].find(
    (element) => element.textContent?.trim() === "Update",
  );
  expect(update?.getAttribute("href")).toContain("/settings/providers");
  expect(button("Continue").disabled).toBe(true);
});

it("checks an agent again once its install command finishes in the setup terminal", async () => {
  using _now = setup();
  appAtomRegistry.set(
    sessionAtom(primaryId),
    AsyncResult.success(session([AuthOrchestrationOperateScope, AuthTerminalOperateScope])),
  );
  appAtomRegistry.set(state.config as Atom.Writable<unknown>, {
    cwd: "/Users/dev",
    environment: { platform: { os: "darwin" } },
    keybindings: [],
    settings: { providerInstances: {}, projectSettingsOverrides: {} },
  });
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, [
    { ...readyClaude, installed: false, status: "error", auth: { status: "unknown" } },
  ]);
  await using _screen = await mountWelcome();
  await vi.waitFor(() => button("Install"));
  await click("Install");
  await vi.waitFor(() => expect(state.writeTerminal).toHaveBeenCalledOnce());
  const { terminalId } = state.openTerminal.mock.calls[0]![0].input;
  const runningTerminalIds = state.runningTerminalIds as Atom.Writable<ReadonlyArray<string>>;
  const recheck = { environmentId: primaryId, input: { instanceId: readyClaude.instanceId } };

  await act(async () => appAtomRegistry.set(runningTerminalIds, [terminalId]));
  expect(state.refreshProviders).not.toHaveBeenCalledWith(recheck);
  // The shell stays open at its prompt after the install, so only the command exits.
  await act(async () => appAtomRegistry.set(runningTerminalIds, []));
  expect(state.refreshProviders).toHaveBeenCalledWith(recheck);
  expect(state.closeTerminal).not.toHaveBeenCalled();
});

it("opens the list of agents to add once the checks find none, even after a wrong first status", async () => {
  using _now = setup();
  const pi = {
    ...readyClaude,
    instanceId: ProviderInstanceId.make("pi"),
    driver: ProviderDriverKind.make("pi"),
  };
  // Pi's first status says installed before its check runs.
  appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, [
    { ...pi, status: "warning", auth: { status: "unknown" } },
  ]);
  await using _screen = await mountWelcome();
  await act(async () =>
    appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, [
      { ...pi, installed: false, status: "error", auth: { status: "unknown" } },
    ]),
  );
  const fold = () =>
    [...document.querySelectorAll("button")].find((element) =>
      element.textContent?.startsWith("Set up an agent"),
    );
  await vi.waitFor(() => expect(fold()?.getAttribute("aria-expanded")).toBe("true"));

  // Turning an agent on starts a new check; the open list stays where the user is working.
  await act(async () =>
    appAtomRegistry.set(state.providers as Atom.Writable<ReadonlyArray<ServerProvider>>, [
      { ...pi, installed: false, status: "warning", auth: { status: "unknown" } },
    ]),
  );
  expect(fold()?.getAttribute("aria-expanded")).toBe("true");
});

it("starts without importing when this connection cannot import projects", async () => {
  using _now = setup();
  setGrant(primaryId, false);
  await using _screen = await mountWelcomeOnProjects();
  expect(pageText()).toContain(permissionMessage);

  await click("Start");
  await vi.waitFor(() => expect(state.onDone).toHaveBeenCalledOnce());
  expect(state.createProject).not.toHaveBeenCalled();
});

it("asks SSH's questions on the machines page and keeps the app-wide dialog closed", async () => {
  using _now = setup();
  let ask: ((request: DesktopSshHostKeyPromptRequest) => void) | undefined;
  const answer = vi.fn().mockResolvedValue(undefined);
  using _bridge = stubGlobal("desktopBridge", {
    onSshHostKeyPrompt: (listener: typeof ask) => {
      ask = listener;
      return () => undefined;
    },
    onSshHostKeyPromptSettled: () => () => undefined,
    resolveSshHostKeyPrompt: answer,
  });
  using _queue = { [Symbol.dispose]: startSshHostKeyPromptQueue() };
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <WelcomePage environmentId={primaryId} onDone={state.onDone} />
      <SshHostKeyPromptDialog />
    </RegistryContext.Provider>,
  );
  await click("Continue");
  await vi.waitFor(() => button("Skip for now"));

  await act(async () =>
    ask?.({
      requestId: "host-key-1",
      host: "devbox",
      destination: "devbox",
      username: "dev",
      keyType: "ED25519",
      fingerprint: "SHA256:abc",
      expiresAt: "2999-01-01T00:00:00.000Z",
    }),
  );
  await vi.waitFor(() => expect(pageText()).toContain("Trust this machine?"));
  expect(pageText()).toContain("SHA256:abc");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  // The machine list stays mounted under the question, so an agent setup in it carries on.
  const list = button("Skip for now");
  expect(list.checkVisibility()).toBe(false);

  await click("Trust and connect");
  await vi.waitFor(() => expect(answer).toHaveBeenCalledWith("host-key-1", true));
  // With no second question, the machine list comes back.
  await vi.waitFor(() => expect(list.checkVisibility()).toBe(true), { timeout: 3_000 });
  expect(pageText()).not.toContain("Trust this machine?");
});
