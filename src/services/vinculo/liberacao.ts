import { ENV } from '../../env';
import { FluxuError } from '../../utils/error';
import { getSqlServerRequest, mssql } from '../../utils/sqlServer';
import { DB_SCHEMA } from '../common';
import { QUERY_TIMEOUT_MS } from './constants';
import { getContextoGravacao, gravarVinculo, montarPlano } from './gravacao';
import { Vinculo } from './utils';

// ----------------------------------------------------------------------
// Vínculos liberados no painel (trip_fuel.vinculo_liberado), como o "Liberar
// para o bot" do CT-e. O bot só grava no legado o que alguém liberou, e só se
// a decisão desta execução for vincular o mesmo abastecimento que a pessoa
// viu.
// ----------------------------------------------------------------------

type Liberacao = {
  viagemAbastecimentoId: number;
  idAbaposto: number;
};

type Resultado = 'recusado' | 'erro';

const getLiberados = async (): Promise<Liberacao[]> => {
  try {
    const request = await getSqlServerRequest(QUERY_TIMEOUT_MS);
    const result = await request.query<Liberacao>(`
      SELECT viagem_abastecimento_id AS viagemAbastecimentoId, id_abaposto AS idAbaposto
      FROM INTEGRATION.${DB_SCHEMA}.vinculo_liberado
      WHERE status = 'liberado'
      ORDER BY liberado_em
    `);
    return result.recordset;
  } catch (error) {
    throw new FluxuError({
      status: 500,
      message: '(getLiberados) Could not read the released links.',
      error,
    });
  }
};

/** Fecha uma liberação sem gravar; só se ela continuar 'liberado'. */
const marcarLiberacao = async (
  viagemAbastecimentoId: number,
  status: Resultado,
  erro: string,
): Promise<void> => {
  const request = await getSqlServerRequest(QUERY_TIMEOUT_MS);
  request.input('va', mssql.Int, viagemAbastecimentoId);
  request.input('status', mssql.VarChar(12), status);
  request.input('erro', mssql.NVarChar(mssql.MAX), erro);
  await request.query(`
    UPDATE INTEGRATION.${DB_SCHEMA}.vinculo_liberado
    SET status = @status, erro = @erro, processado_em = GETDATE()
    WHERE viagem_abastecimento_id = @va AND status = 'liberado'
  `);
};

/** A mensagem do banco (RAISERROR) por baixo do FluxuError, para o painel. */
const mensagemDoErro = (error: unknown): string => {
  const causa = error instanceof FluxuError ? error.error : error;
  if (causa instanceof Error) return causa.message;
  return error instanceof Error ? error.message : String(error);
};

/** Por que a decisão desta execução não bate com o que foi liberado. */
const motivoRecusa = (
  liberacao: Liberacao,
  vinculo: Vinculo | undefined,
): string | null => {
  if (!vinculo) {
    return 'O previsto não está mais pendente numa viagem aberta (vinculado, apagado ou viagem encerrada).';
  }
  if (vinculo.decisao !== 'vincular') {
    return `A decisão do bot mudou para "${vinculo.decisao}"${vinculo.motivo ? ` (${vinculo.motivo})` : ''}.`;
  }
  if (vinculo.realizado?.idAbaposto !== liberacao.idAbaposto) {
    return `O bot agora escolhe outro abastecimento (${vinculo.realizado?.idAbaposto ?? '-'}), não o liberado (${liberacao.idAbaposto}).`;
  }
  return null;
};

/**
 * Grava os vínculos liberados que ainda batem com a decisão desta execução.
 * Um por viagem a cada execução: gravar um previsto desloca o odômetro dos
 * próximos da viagem, e a decisão deles é refeita na execução seguinte.
 *
 * Só grava na ordem da viagem: com um previsto anterior pendente, a liberação
 * espera. Gravar fora de ordem deslocaria o odômetro dos próximos duas vezes.
 */
export const processarLiberados = async (
  vinculos: Vinculo[],
): Promise<{ gravados: number; recusados: number; erros: number }> => {
  const fnName = 'processarLiberados';
  const contagem = { gravados: 0, recusados: 0, erros: 0 };

  const liberados = await getLiberados();
  if (liberados.length === 0) return contagem;

  if (ENV.BOT_DRY_RUN) {
    console.info(
      `[Fluxu] (${fnName}) ${liberados.length} liberados aguardando: BOT_DRY_RUN ligado, nada é gravado no legado.`,
    );
    return contagem;
  }

  const porPrevisto = new Map(
    vinculos.map((v) => [v.previsto.viagemAbastecimentoId, v]),
  );
  const viagensGravadas = new Set<number>();
  // a menor sequência pendente de cada viagem: só ela pode ser gravada
  const primeiraPendente = new Map<number, number>();
  for (const v of vinculos) {
    const seq = v.previsto.sequencia ?? 0;
    const atual = primeiraPendente.get(v.previsto.viagemId);
    if (atual === undefined || seq < atual) {
      primeiraPendente.set(v.previsto.viagemId, seq);
    }
  }

  for (const liberacao of liberados) {
    const vinculo = porPrevisto.get(liberacao.viagemAbastecimentoId);
    if (vinculo && viagensGravadas.has(vinculo.previsto.viagemId)) continue;
    if (
      vinculo &&
      (vinculo.previsto.sequencia ?? 0) >
        (primeiraPendente.get(vinculo.previsto.viagemId) ?? 0)
    ) {
      continue;
    }

    try {
      const recusa = motivoRecusa(liberacao, vinculo);
      if (recusa) {
        await marcarLiberacao(
          liberacao.viagemAbastecimentoId,
          'recusado',
          recusa,
        );
        contagem.recusados++;
        continue;
      }

      const [contexto] = await getContextoGravacao([liberacao]);
      const resultado = contexto
        ? montarPlano(contexto)
        : { erro: 'previsto ou abastecimento não encontrado' };
      if ('erro' in resultado) {
        await marcarLiberacao(
          liberacao.viagemAbastecimentoId,
          'erro',
          `Não foi possível montar o vínculo: ${resultado.erro}.`,
        );
        contagem.erros++;
        continue;
      }

      const lancamentoId = await gravarVinculo(resultado.plano);
      viagensGravadas.add(resultado.plano.viagemId);
      contagem.gravados++;
      console.info(
        `[Fluxu] (${fnName}) Gravado o previsto ${liberacao.viagemAbastecimentoId} com o abastecimento ${liberacao.idAbaposto} (lançamento ${lancamentoId})`,
      );
    } catch (error) {
      console.error(
        `[Fluxu] (${fnName}) Previsto ${liberacao.viagemAbastecimentoId}: `,
        error,
      );
      contagem.erros++;
      // a gravação foi desfeita; se nem o erro der para registrar, fica
      // 'liberado' e a próxima execução tenta de novo
      await marcarLiberacao(
        liberacao.viagemAbastecimentoId,
        'erro',
        mensagemDoErro(error),
      ).catch((e) => console.error(`[Fluxu] (${fnName}) `, e));
    }
  }

  return contagem;
};
