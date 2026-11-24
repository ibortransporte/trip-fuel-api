import mssql from 'mssql';
import { ENV } from '../env';
import { FluxuError } from './error';

// ----------------------------------------------------------------------

export { mssql };

// ----------------------------------------------------------------------

export type Client_SQLServer = mssql.ConnectionPool;

let pool: Promise<Client_SQLServer> | null = null;

export const getSqlServerClient = async (): Promise<Client_SQLServer> => {
  if (!pool) {
    const newPool = new mssql.ConnectionPool({
      server: ENV.MSSQL_HOST,
      authentication: {
        type: 'default',
        options: {
          userName: ENV.MSSQL_USER,
          password: ENV.MSSQL_PASSWORD,
        },
      },
      options: {
        port: ENV.MSSQL_PORT,
        trustServerCertificate: true,
        cryptoCredentialsDetails: {},
        requestTimeout: 30000,
        // the legacy DATETIME columns hold Brasília time without offset; with
        // the default (true) the driver reads and writes them as UTC, 3h off
        useUTC: false,
      },
    });
    newPool.on('error', () => (pool = null));
    pool = newPool.connect().catch((error) => {
      pool = null;
      console.error('[Fluxu] SQL Server connection error: ', error);
      throw new FluxuError({
        status: 500,
        message: 'Erro de conexão ao banco de dados.',
        error,
      });
    });
  }
  return pool;
};

/**
 * Request with its own timeout. The pool uses 30s, too short for the reads
 * that cross FROTA and GEOPROCESSAMENTO. The driver accepts the per-request
 * override, but @types/mssql declares `request()` without arguments, hence
 * the cast.
 */
export const getSqlServerRequest = async (
  timeoutMs: number,
): Promise<mssql.Request> => {
  const pool = await getSqlServerClient();
  return (
    pool as unknown as {
      request(conf: { requestTimeout: number }): mssql.Request;
    }
  ).request({ requestTimeout: timeoutMs });
};
