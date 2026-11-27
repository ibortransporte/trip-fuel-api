import { ENV } from '../env';
import { syncVinculoArla } from '../services/arla';
import { syncVinculoAbastecimento } from '../services/vinculo';

// ----------------------------------------------------------------------
// Uma execução dos jobs, sem o loop. Para testes acompanhados:
//
//   npm run uma-vez                          diesel e ARLA, só decide (BOT_DRY_RUN do .env)
//   npm run uma-vez -- arla                  só o ARLA
//   BOT_DRY_RUN=false npm run uma-vez        grava no legado o que foi liberado
// ----------------------------------------------------------------------

(async () => {
  const job = process.argv[2];
  console.info(
    `[Fluxu] Uma execução (${job ?? 'todos'}). DRY RUN: ${ENV.BOT_DRY_RUN}`,
  );
  if (!job || job === 'diesel') await syncVinculoAbastecimento();
  if (!job || job === 'arla') await syncVinculoArla();
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
