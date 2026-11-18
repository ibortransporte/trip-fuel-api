import { z } from 'zod';
import * as dotenv from 'dotenv';

dotenv.config();

// ----------------------------------------------------------------------

const envs = z
  .object({
    NODE_ENV: z.enum(['production']),
    TZ: z.enum(['America/Sao_Paulo']),
    BOT_SAVE_JOBS: z.enum(['true', 'false']).default('true'),
    // true = evaluates and logs the matches but never writes to FROTA
    BOT_DRY_RUN: z.enum(['true', 'false']).default('true'),
    //
    MSSQL_HOST: z.string().nonempty(),
    MSSQL_PORT: z.coerce.number(),
    MSSQL_USER: z.string().nonempty(),
    MSSQL_PASSWORD: z.string().nonempty(),
  })
  .parse(process.env);

export const ENV = {
  NODE_ENV: envs.NODE_ENV,
  TZ: envs.TZ,
  BOT_SAVE_JOBS: envs.BOT_SAVE_JOBS === 'true',
  BOT_DRY_RUN: envs.BOT_DRY_RUN === 'true',
  //
  MSSQL_HOST: envs.MSSQL_HOST,
  MSSQL_PORT: envs.MSSQL_PORT,
  MSSQL_USER: envs.MSSQL_USER,
  MSSQL_PASSWORD: envs.MSSQL_PASSWORD,
};
