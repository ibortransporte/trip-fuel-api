import { ENV } from './env';
import { syncVinculoArla } from './services/arla';
import { syncVinculoAbastecimento } from './services/vinculo';
import { createLoopExecutor } from './utils/loopExecutor';

// ----------------------------------------------------------------------

// prefix all console methods with a timestamp
(['log', 'info', 'warn', 'error'] as const).forEach((method) => {
  const original = console[method].bind(console);
  console[method] = (...args: unknown[]) =>
    original(`[${new Date().toISOString()}]`, ...args);
});

//

console.info('[Fluxu] Starting BOT API');
console.info(`[Fluxu] TZ: ${ENV.TZ}`);
console.info(`[Fluxu] DRY RUN: ${ENV.BOT_DRY_RUN}`);

// ----------------------------------------------------------------------

// one executor per job (createLoopExecutor): runs never overlap, errors are
// logged by the executor
const executors: ReturnType<typeof createLoopExecutor>[] = [
  createLoopExecutor({
    id: 'vinculo-abastecimento',
    fn: syncVinculoAbastecimento,
    timeoutMs: 30 * 60_000,
    intervalMs: 15 * 60_000,
  }),
  createLoopExecutor({
    id: 'vinculo-arla',
    fn: syncVinculoArla,
    timeoutMs: 30 * 60_000,
    intervalMs: 15 * 60_000,
  }),
];

// ----------------------------------------------------------------------

// waits for the running execution so a run is not cut halfway
const shutdown = async (signal: string) => {
  console.info(`[Fluxu] ${signal} received, shutting down...`);
  await Promise.all(executors.map((executor) => executor.stop()));
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
