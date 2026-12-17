import { ENV } from '../../env';
import { FluxuError } from '../../utils/error';
import { getSqlServerRequest, mssql } from '../../utils/sqlServer';
import { DB_SCHEMA } from '../common';
import { QUERY_TIMEOUT_MS, TOLERANCIA_LITROS } from './constants';
import { getContextoGravacao, gravarVinculo, montarPlano } from './gravacao';
import { getOpcoes, Motivo, Vinculo } from './utils';

// ----------------------------------------------------------------------
// Vínculos liberados (trip_fuel.vinculo_liberado). O bot só grava no legado o
// que está liberado, e confere de novo antes de gravar:
// - origem 'automatico' (o próprio bot, com bot_controle.automatico ligado)
//   ou 'manual' (alguém no painel): só se a decisão desta execução continua
//   vincular o mesmo abastecimento;
// - origem 'excecao' (alguém liberou uma exceção no painel): só se continua
//   uma exceção que o bot sabe gravar (MOTIVOS_LIBERAVEIS) e o abastecimento
//   é o indicado (ou um dos candidatos, em vários candidatos).
// ----------------------------------------------------------------------

/**
 * Exceções que alguém pode liberar no painel: todas têm um abastecimento no
 * posto previsto e o bot grava como a tela grava. As outras (posto diferente,
 * previsto sem odômetro) precisam de correção na tela antes: em 60 dias de
 * vínculos da tela (16/12/2026), nenhum tem posto diferente do previsto; o
 * operador troca o posto do previsto antes de vincular.
 */
export const MOTIVOS_LIBERAVEIS: Motivo[] = [
  'odometro_fora',
  'litros_acima',
  'acima_tanque',
  'varios_candidatos',
];

const NOME_AUTOMATICO = 'Bot (automático)';

type Liberacao = {
  viagemAbastecimentoId: number;
  idAbaposto: number;
  origem: 'manual' | 'automatico' | 'excecao';
  justificativa: string | null;
};

type Resultado = 'recusado' | 'erro';

const getLiberados = async (): Promise<Liberacao[]> => {
  try {
    const request = await getSqlServerRequest(QUERY_TIMEOUT_MS);
    const result = await request.query<Liberacao>(`
      SELECT viagem_abastecimento_id AS viagemAbastecimentoId, id_abaposto AS idAbaposto,
        origem, justificativa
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

/** A menor sequência pendente de cada viagem: só ela pode ser gravada. */
const getPrimeiraPendente = (vinculos: Vinculo[]): Map<number, number> => {
  const primeira = new Map<number, number>();
  for (const v of vinculos) {
    const seq = v.previsto.sequencia ?? 0;
    const atual = primeira.get(v.previsto.viagemId);
    if (atual === undefined || seq < atual) {
      primeira.set(v.previsto.viagemId, seq);
    }
  }
  return primeira;
};

/** Por que a decisão desta execução não bate com o que foi liberado. */
const motivoRecusa = (
  liberacao: Liberacao,
  vinculo: Vinculo | undefined,
): string | null => {
  if (!vinculo) {
    return 'O previsto não está mais pendente numa viagem aberta (vinculado, apagado ou viagem encerrada).';
  }
  const mudou = `A decisão do bot mudou para "${vinculo.decisao}"${vinculo.motivo ? ` (${vinculo.motivo})` : ''}.`;

  if (liberacao.origem !== 'excecao') {
    if (vinculo.decisao !== 'vincular') return mudou;
    if (vinculo.realizado?.idAbaposto !== liberacao.idAbaposto) {
      return `O bot agora escolhe outro abastecimento (${vinculo.realizado?.idAbaposto ?? '-'}), não o autorizado (${liberacao.idAbaposto}).`;
    }
    return null;
  }

  // exceção liberada: pode ter virado "vincular" (com o mesmo abastecimento)
  // ou continuar uma exceção que o bot sabe gravar
  if (vinculo.decisao === 'aguardando') return mudou;
  if (
    vinculo.decisao === 'excecao' &&
    (!vinculo.motivo || !MOTIVOS_LIBERAVEIS.includes(vinculo.motivo))
  ) {
    return `${mudou} Essa exceção precisa ser ajustada no sistema de viagens.`;
  }
  const permitidos = [
    vinculo.realizado?.idAbaposto,
    ...getOpcoes(vinculo).map((a) => a.id),
  ];
  if (!permitidos.includes(liberacao.idAbaposto)) {
    return `O abastecimento autorizado (${liberacao.idAbaposto}) não é mais o indicado pelo bot (${vinculo.realizado?.idAbaposto ?? '-'}).`;
  }
  return null;
};

/**
 * No modo automático, libera as decisões "vincular" que podem ser gravadas
 * nesta execução (a primeira pendente de cada viagem), em nome do bot. Uma
 * liberação automática recusada volta a valer se a decisão voltou a ser
 * vincular; as com erro, desfeitas ou feitas por alguém ficam como estão.
 */
export const liberarAutomaticos = async (
  vinculos: Vinculo[],
): Promise<number> => {
  if (ENV.BOT_DRY_RUN) return 0;

  const primeiraPendente = getPrimeiraPendente(vinculos);
  const liberar = vinculos.filter(
    (v) =>
      v.decisao === 'vincular' &&
      v.realizado !== null &&
      (v.previsto.sequencia ?? 0) ===
        primeiraPendente.get(v.previsto.viagemId),
  );
  if (liberar.length === 0) return 0;

  try {
    let total = 0;
    // 2 parameters per row, far below the 2100 limit of a request
    for (let i = 0; i < liberar.length; i += 500) {
      const lote = liberar.slice(i, i + 500);
      const request = await getSqlServerRequest(QUERY_TIMEOUT_MS);
      request.input('nome', mssql.NVarChar(200), NOME_AUTOMATICO);
      const values = lote
        .map((v, j) => {
          request.input(`va${j}`, mssql.Int, v.previsto.viagemAbastecimentoId);
          request.input(`aba${j}`, mssql.Int, v.realizado?.idAbaposto);
          return `(@va${j}, @aba${j})`;
        })
        .join(', ');
      const result = await request.query(`
        MERGE INTEGRATION.${DB_SCHEMA}.vinculo_liberado WITH (HOLDLOCK) AS target
        USING (VALUES ${values}) AS src (viagem_abastecimento_id, id_abaposto)
        ON target.viagem_abastecimento_id = src.viagem_abastecimento_id
        WHEN MATCHED AND target.origem = 'automatico' AND target.status = 'recusado' THEN UPDATE SET
          id_abaposto = src.id_abaposto,
          status = 'liberado',
          erro = NULL,
          processado_em = NULL,
          liberado_em = GETDATE()
        WHEN NOT MATCHED THEN INSERT (viagem_abastecimento_id, id_abaposto, user_name, origem)
          VALUES (src.viagem_abastecimento_id, src.id_abaposto, @nome, 'automatico');
      `);
      total += result.rowsAffected[0] ?? 0;
    }
    return total;
  } catch (error) {
    throw new FluxuError({
      status: 500,
      message: '(liberarAutomaticos) Could not release the links.',
      error,
    });
  }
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
  const primeiraPendente = getPrimeiraPendente(vinculos);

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
        ? montarPlano(contexto, liberacao.justificativa)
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
      // a tela pede justificativa acima da tolerância; o painel exige o texto
      // ao liberar, e sem ele o bot não grava
      if (
        !resultado.plano.detalhe.PendenciaConfirmada &&
        !resultado.plano.justificativa
      ) {
        await marcarLiberacao(
          liberacao.viagemAbastecimentoId,
          'recusado',
          `A diferença de litros passa de ${TOLERANCIA_LITROS} L e a autorização não tem justificativa.`,
        );
        contagem.recusados++;
        continue;
      }

      const lancamentoId = await gravarVinculo(resultado.plano);
      viagensGravadas.add(resultado.plano.viagemId);
      contagem.gravados++;
      console.info(
        `[Fluxu] (${fnName}) Gravado o previsto ${liberacao.viagemAbastecimentoId} com o abastecimento ${liberacao.idAbaposto} (lançamento ${lancamentoId}, ${liberacao.origem})`,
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
