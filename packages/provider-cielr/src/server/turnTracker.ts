/**
 * A turn is a user prompt's turn once a `session/prompt` answer names its id, and a wake before.
 * The shared adapter asks only after its run's last prompt settled. 3 orders still misplace
 * another turn's updates there (`provider-acp` work): a wake read before the settle, a failed
 * steer, and a steer into a wake whose first updates were already buffered.
 */
export function makeCielrTurnTracker() {
  const promptTurns = new Set<string>();
  return {
    /** Call with the turn id of every `session/prompt` answer, a result or a failure. */
    answered: (turnId: string | undefined) => {
      if (turnId !== undefined) promptTurns.add(turnId);
    },
    /** True for an update of a turn no prompt answer has named. */
    isWake: (turnId: string): boolean => !promptTurns.has(turnId),
  };
}

export type CielrTurnTracker = ReturnType<typeof makeCielrTurnTracker>;
