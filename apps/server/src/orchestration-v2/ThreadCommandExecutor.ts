import type { ProjectId, ThreadId } from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

/** The projects whose admission lock the current fiber holds, so taking one again is a no-op. */
const HeldProjectAdmissions = Context.Reference<ReadonlySet<ProjectId>>(
  "t3/orchestration-v2/ThreadCommandExecutor/HeldProjectAdmissions",
  { defaultValue: () => new Set() },
);

/**
 * Lock order, outermost first: a project's admission lock, then the deletion lock, then thread
 * locks. Taking them in another order can deadlock.
 */
export class ThreadCommandExecutor extends Context.Service<
  ThreadCommandExecutor,
  KeyedLock.KeyedLock<ThreadId> & {
    /**
     * One thread deletion plans and commits at a time: each decides what its deleted fork
     * sources keep for the forks still alive. Take it before any thread lock.
     */
    readonly withDeletionLock: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    /**
     * A project's deletion holds this from listing its threads to committing the project's
     * deletion, and every command that creates a thread in the project takes it, so no thread
     * lands in a project that is being deleted. Waiting for it can be interrupted, also inside
     * an uninterruptible caller. A fiber that holds it can take it again.
     */
    readonly withProjectAdmission: <A, E, R>(
      projectId: ProjectId,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
  }
>()("t3/orchestration-v2/ThreadCommandExecutor") {}

export const make = Effect.gen(function* () {
  const deletion = yield* Semaphore.make(1);
  // One permit per project, kept for the server's life: projects are few.
  const admissions = new Map<ProjectId, Semaphore.Semaphore>();
  const admission = (projectId: ProjectId) => {
    const existing = admissions.get(projectId);
    if (existing !== undefined) return existing;
    const created = Semaphore.makeUnsafe(1);
    admissions.set(projectId, created);
    return created;
  };
  return ThreadCommandExecutor.of({
    ...(yield* KeyedLock.make<ThreadId>()),
    withDeletionLock: Effect.fn("ThreadCommandExecutor.withDeletionLock")(function* <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) {
      return yield* deletion.withPermit(effect);
    }),
    withProjectAdmission: Effect.fn("ThreadCommandExecutor.withProjectAdmission")(function* <
      A,
      E,
      R,
    >(projectId: ProjectId, effect: Effect.Effect<A, E, R>) {
      const held = yield* HeldProjectAdmissions;
      if (held.has(projectId)) return yield* effect;
      const semaphore = admission(projectId);
      // Only the wait can be interrupted, even inside an uninterruptible caller. The effect
      // keeps its caller's interruptibility.
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.interruptible(semaphore.take(1)).pipe(
          Effect.andThen(
            restore(
              Effect.provideService(effect, HeldProjectAdmissions, new Set([...held, projectId])),
            ).pipe(Effect.ensuring(semaphore.release(1))),
          ),
        ),
      );
    }),
  });
});

export const layer = Layer.effect(ThreadCommandExecutor, make);
