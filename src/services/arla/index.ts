import { ENV } from '../../env';
import { isJobAtivo, saveSyncJobs } from '../common';
import { processarArlasLiberados } from './gravacao';
import { decidirArlas, getArlas, saveArlas } from './utils';

// ----------------------------------------------------------------------

/** O que o interruptor disse na última execução, para logar só as mudanças. */
let ativo = true;

/**
 * Lançamento de ARLA em viagem. Lê os ARLA sem despesa das viagens abertas,
 * decide e grava a decisão em INTEGRATION.trip_fuel.vinculo_arla.
 *
 * No legado (FROTA.desppos) só grava os ARLA que alguém liberou
 * (trip_fuel.arla_liberado) e que ainda batem com a decisão, e só com
 * BOT_DRY_RUN=false.
 */
export const syncVinculoArla = async (): Promise<void> => {
  const fnName = 'syncVinculoArla';
  const jobStartedAt = new Date();

  try {
    const agora = await isJobAtivo('vinculo-arla');
    if (agora !== ativo) {
      console.info(
        `[Fluxu] (${fnName}) Interruptor (trip_fuel.bot_controle) ${agora ? 'ligado' : 'desligado'}`,
      );
      ativo = agora;
    }
    if (!agora) return;

    console.info(`[Fluxu] (${fnName}) Iniciando...`);

    const arlas = await getArlas();
    const vinculos = decidirArlas(arlas);
    await saveArlas(vinculos, ENV.BOT_DRY_RUN);
    const liberados = await processarArlasLiberados(vinculos);

    const total = (decisao: string) =>
      vinculos.filter((v) => v.decisao === decisao).length;
    console.info(
      `[Fluxu] (${fnName}) Finalizado. ${arlas.length} ARLA sem despesa: ` +
        `${total('vincular')} vincular, ${total('excecao')} exceção, ` +
        `${total('aguardando')} aguardando; liberados: ` +
        `${liberados.gravados} gravados, ${liberados.recusados} recusados, ` +
        `${liberados.erros} com erro ` +
        `(${Math.round((Date.now() - jobStartedAt.getTime()) / 1000)}s)`,
    );

    await saveSyncJobs([
      {
        type: 'vinculo-arla',
        error: null,
        started_at: jobStartedAt,
        ended_at: new Date(),
      },
    ]);
  } catch (error) {
    console.error(`[Fluxu] (${fnName}) Error: `, error);

    await saveSyncJobs([
      {
        type: 'vinculo-arla',
        error,
        started_at: jobStartedAt,
        ended_at: new Date(),
      },
    ]);
  }
};
