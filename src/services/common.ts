import { ENV } from '../env';
import { errorParser, FluxuError } from '../utils/error';
import { getSqlServerClient, mssql } from '../utils/sqlServer';

// ----------------------------------------------------------------------

/** SQL Server schema of this bot: INTEGRATION.<DB_SCHEMA>.* (see sql/schema.sql) */
export const DB_SCHEMA = 'trip_fuel';

/** one value per loop executor registered in index.ts */
export type SyncJobType = 'vinculo-abastecimento' | 'vinculo-arla';

// ----------------------------------------------------------------------

/**
 * Whether a job may run (INTEGRATION.trip_fuel.bot_controle), the switch a
 * person turns off with SQL. Without the row the job runs.
 */
export const isJobAtivo = async (job: SyncJobType): Promise<boolean> => {
  try {
    const client = await getSqlServerClient();
    const request = client.request();
    request.input('job', mssql.VarChar(64), job);

    const result = await request.query<{ ativo: boolean }>(`
      SELECT ativo FROM INTEGRATION.${DB_SCHEMA}.bot_controle WHERE job = @job
    `);
    return result.recordset[0]?.ativo ?? true;
  } catch (error) {
    throw new FluxuError({
      status: 500,
      message: '(isJobAtivo) Could not read the bot switch.',
      error,
    });
  }
};

/**
 * Whether the job writes its own "vincular" decisions, with no one releasing
 * them (trip_fuel.bot_controle.automatico; sql/automatico.sql). Without the
 * row it does not: only what was released in the panel is written.
 */
export const isAutomatico = async (job: SyncJobType): Promise<boolean> => {
  try {
    const client = await getSqlServerClient();
    const request = client.request();
    request.input('job', mssql.VarChar(64), job);

    const result = await request.query<{ automatico: boolean }>(`
      SELECT automatico FROM INTEGRATION.${DB_SCHEMA}.bot_controle WHERE job = @job
    `);
    return result.recordset[0]?.automatico ?? false;
  } catch (error) {
    throw new FluxuError({
      status: 500,
      message: '(isAutomatico) Could not read the automatic switch.',
      error,
    });
  }
};

/** Records how each execution went. Old rows (> 60 days) are cleaned up. */
export const saveSyncJobs = async (
  jobs: {
    type: SyncJobType;
    error: unknown;
    started_at: Date;
    ended_at: Date;
  }[],
): Promise<void> => {
  if (!ENV.BOT_SAVE_JOBS || jobs.length === 0) return;

  try {
    const client = await getSqlServerClient();
    const request = client.request();

    const rows = jobs
      .map((item, i) => {
        const prefix = `p${i}`;
        request.input(`${prefix}_type`, mssql.NVarChar, item.type);
        request.input(
          `${prefix}_error`,
          mssql.NVarChar,
          item.error ? JSON.stringify(errorParser(item.error)) : null,
        );
        request.input(`${prefix}_started_at`, mssql.DateTime, item.started_at);
        request.input(`${prefix}_ended_at`, mssql.DateTime, item.ended_at);
        request.input(
          `${prefix}_duration_ms`,
          mssql.Float,
          item.ended_at.getTime() - item.started_at.getTime(),
        );

        return `(
          @${prefix}_type,
          @${prefix}_error,
          @${prefix}_started_at,
          @${prefix}_ended_at,
          @${prefix}_duration_ms
        )`;
      })
      .join(', ');

    await request.query(`
      DELETE FROM INTEGRATION.${DB_SCHEMA}.sync_job WHERE started_at < DATEADD(DAY, -60, GETDATE());

      INSERT INTO INTEGRATION.${DB_SCHEMA}.sync_job (type, error, started_at, ended_at, duration_ms)
      VALUES ${rows}
    `);
  } catch (error) {
    throw new FluxuError({
      status: 500,
      message: '(saveSyncJobs) Could not save sync jobs.',
      error,
    });
  }
};
