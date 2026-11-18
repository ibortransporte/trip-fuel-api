import { errorHandler } from './error';

// ----------------------------------------------------------------------

type LoopExecutorParams = {
  id: string;
  fn: () => Promise<void>;
  timeoutMs: number; // how long a run may take before it is reported as stuck
  intervalMs: number; // minimum interval between runs
  pollMs?: number; // how often to check
};

// ----------------------------------------------------------------------

export const createLoopExecutor = ({
  id,
  fn,
  timeoutMs,
  intervalMs,
  pollMs = 5000,
}: LoopExecutorParams) => {
  let lastExecutedAt: number | null = null;
  let loopTimeout: NodeJS.Timeout | number | undefined;
  let runningExecution: Promise<void> | null = null;

  const isWithinInterval = () =>
    lastExecutedAt !== null && Date.now() - lastExecutedAt < intervalMs;

  const executeCheck = async () => {
    // runs never overlap: each one owns a browser, so a slow execution must
    // delay the next one instead of getting a second one started on top of it
    if (runningExecution) return;
    if (isWithinInterval()) return;

    lastExecutedAt = Date.now();

    // timeoutMs no longer gates the re-run (that is what caused browsers to
    // stack up); it only flags a run that is taking longer than expected
    const stuckWarning = setTimeout(() => {
      console.warn(
        `[Fluxu] (loopExecutor) Execução "${id}" passou de ${Math.round(
          timeoutMs / 60_000,
        )}min e ainda está rodando.`,
      );
    }, timeoutMs);

    runningExecution = fn()
      .catch((error) => {
        errorHandler({ origin: `loopExecutor (id: ${id})`, error });
      })
      .finally(() => {
        clearTimeout(stuckWarning);
        runningExecution = null;
      });

    await runningExecution;
  };

  const loop = () => {
    clearTimeout(loopTimeout);
    loopTimeout = setTimeout(() => {
      void executeCheck();
      loop();
    }, pollMs);
  };

  loop();

  return {
    stop: (): Promise<void> => {
      clearTimeout(loopTimeout);
      return runningExecution ?? Promise.resolve();
    },
  };
};
