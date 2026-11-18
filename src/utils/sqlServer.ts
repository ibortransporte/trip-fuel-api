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
