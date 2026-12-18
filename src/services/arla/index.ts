import { ENV } from '../../env';
import { isAutomatico, isJobAtivo, saveSyncJobs } from '../common';
import { liberarArlasAutomaticos, processarArlasLiberados } from './gravacao';
import { decidirArlas, getArlas, saveArlas } from './utils';

// ----------------------------------------------------------------------

/** O que o interruptor disse na última execução, para logar só as mudanças. */
let ativo = true;

/**
 * Lançamento de ARLA em viagem. Lê os ARLA sem despesa das viagens abertas,
 * decide e grava a decisão em INTEGRATION.trip_fuel.vinculo_arla.
 *
 * No legado (FROTA.desppos) só grava os ARLA liberados
 * (trip_fuel.arla_liberado) que a decisão ainda deixa gravar, e só com
 * BOT_DRY_RUN=false. Com o modo automático ligado (bot_controle.automatico),
 * o próprio bot libera as decisões "vincular"; as exceções (falta dado ou
 * viagem) se ajustam no sistema de viagens.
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
    const automaticos = (await isAutomatico('vinculo-arla'))
      ? await liberarArlasAutomaticos(vinculos)
      : 0;
    const liberados = await processarArlasLiberados(vinculos);

    const total = (decisao: string) =>
      vinculos.filter((v) => v.decisao === decisao).length;
    console.info(
      `[Fluxu] (${fnName}) Finalizado. ${arlas.length} ARLA sem despesa: ` +
        `${total('vincular')} vincular, ${total('excecao')} exceção, ` +
        `${total('aguardando')} aguardando; ${automaticos} liberados pelo bot; liberados: ` +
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
