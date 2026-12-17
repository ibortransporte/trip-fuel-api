import { ENV } from '../../env';
import { isAutomatico, isJobAtivo, saveSyncJobs } from '../common';
import { conferirGravados } from './conferencia';
import { liberarAutomaticos, processarLiberados } from './liberacao';
import {
  decidirVinculos,
  getPrevistos,
  getRealizados,
  saveVinculos,
} from './utils';

// ----------------------------------------------------------------------

/** O que o interruptor disse na última execução, para logar só as mudanças. */
let ativo = true;

/**
 * Vínculo automático de abastecimento (fase 1). Lê os previstos pendentes das
 * viagens abertas, casa com os abastecimentos realizados e grava a decisão em
 * INTEGRATION.trip_fuel.vinculo.
 *
 * No legado (FROTA / GEOPROCESSAMENTO) só grava os vínculos liberados que
 * ainda batem com a decisão (liberacao.ts), e só com BOT_DRY_RUN=false. Com
 * o modo automático ligado (bot_controle.automatico), o próprio bot libera as
 * decisões "vincular"; as exceções só alguém libera, no painel.
 */
export const syncVinculoAbastecimento = async (): Promise<void> => {
  const fnName = 'syncVinculoAbastecimento';
  const jobStartedAt = new Date();

  try {
    const agora = await isJobAtivo('vinculo-abastecimento');
    if (agora !== ativo) {
      console.info(
        `[Fluxu] (${fnName}) Interruptor (trip_fuel.bot_controle) ${agora ? 'ligado' : 'desligado'}`,
      );
      ativo = agora;
    }
    if (!agora) return;

    console.info(`[Fluxu] (${fnName}) Iniciando...`);

    const previstos = await getPrevistos();
    if (previstos.length === 0) {
      console.info(`[Fluxu] (${fnName}) Nenhum previsto pendente`);
      // o que estava liberado não está mais pendente: fecha como recusado
      await processarLiberados([]);
      await saveSyncJobs([
        {
          type: 'vinculo-abastecimento',
          error: null,
          started_at: jobStartedAt,
          ended_at: new Date(),
        },
      ]);
      return;
    }

    const realizados = await getRealizados(previstos);
    const vinculos = decidirVinculos(previstos, realizados);
    await saveVinculos(vinculos, ENV.BOT_DRY_RUN);
    const automaticos = (await isAutomatico('vinculo-abastecimento'))
      ? await liberarAutomaticos(vinculos)
      : 0;
    const liberados = await processarLiberados(vinculos);
    const alertas = await conferirGravados();

    const total = (decisao: string) =>
      vinculos.filter((v) => v.decisao === decisao).length;
    console.info(
      `[Fluxu] (${fnName}) Finalizado. ${previstos.length} previstos, ` +
        `${realizados.length} abastecimentos livres: ` +
        `${total('vincular')} vincular, ${total('excecao')} exceção, ` +
        `${total('aguardando')} aguardando; ${automaticos} liberados pelo bot; liberados: ` +
        `${liberados.gravados} gravados, ${liberados.recusados} recusados, ` +
        `${liberados.erros} com erro; ${alertas} gravados com alerta ` +
        `(${Math.round((Date.now() - jobStartedAt.getTime()) / 1000)}s)`,
    );

    await saveSyncJobs([
      {
        type: 'vinculo-abastecimento',
        error: null,
        started_at: jobStartedAt,
        ended_at: new Date(),
      },
    ]);
  } catch (error) {
    console.error(`[Fluxu] (${fnName}) Error: `, error);

    await saveSyncJobs([
      {
        type: 'vinculo-abastecimento',
        error,
        started_at: jobStartedAt,
        ended_at: new Date(),
      },
    ]);
  }
};
