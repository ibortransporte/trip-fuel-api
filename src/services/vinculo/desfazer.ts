import { ENV } from '../../env';
import { FluxuError } from '../../utils/error';
import {
  getSqlServerClient,
  getSqlServerRequest,
  mssql,
} from '../../utils/sqlServer';
import { DB_SCHEMA } from '../common';
import { QUERY_TIMEOUT_MS } from './constants';
import { PlanoGravacao } from './gravacao';

// ----------------------------------------------------------------------
// Desfaz um vínculo gravado pelo bot, a partir de trip_fuel.lancamento. A
// tela do legado não desvincula (só cancelando a viagem inteira), então este
// é o caminho para corrigir um erro do bot.
//
// Só desfaz o que continua exatamente como o bot deixou; qualquer coisa
// diferente (despesa já no Protheus, viagem encerrada, próximos previstos já
// vinculados) recusa sem mexer em nada, e a correção é manual.
// ----------------------------------------------------------------------

export type Lancamento = {
  id: number;
  status: string;
  createdAt: Date;
  plano: PlanoGravacao;
  detalheId: number | null;
  /** odometro: o OdometroPrevisto que o bot gravou no recriado */
  recriados: { antigo: number; novo: number; odometro?: number | null }[];
};

export type Conferencia = {
  lancamento: Lancamento;
  /** vazio = pode desfazer */
  problemas: string[];
};

// ----------------------------------------------------------------------

const getLancamento = async (id: number): Promise<Lancamento | null> => {
  const request = await getSqlServerRequest(QUERY_TIMEOUT_MS);
  request.input('id', mssql.Int, id);
  const result = await request.query<{
    id: number;
    status: string;
    createdAt: Date;
    plano: string;
    detalheId: number | null;
    recriados: string | null;
  }>(`
    SELECT id, status, created_at AS createdAt, plano, detalhe_id AS detalheId,
      previstos_recriados AS recriados
    FROM INTEGRATION.${DB_SCHEMA}.lancamento
    WHERE id = @id
  `);
  const row = result.recordset[0];
  if (!row) return null;
  return {
    ...row,
    plano: JSON.parse(row.plano) as PlanoGravacao,
    recriados: row.recriados
      ? (JSON.parse(row.recriados) as Lancamento['recriados'])
      : [],
  };
};

/**
 * As conferências, em T-SQL; cada falha vira uma linha em @problemas. Com
 * trava, segura as linhas até o fim da transação.
 */
const sqlConferencia = (
  request: mssql.Request,
  l: Lancamento,
  trava: boolean,
): string => {
  const t = trava ? 'WITH (UPDLOCK, HOLDLOCK)' : '';
  const { plano } = l;
  request.input('id', mssql.Int, l.id);
  request.input('va', mssql.Int, plano.viagemAbastecimentoId);
  request.input('viagem', mssql.Int, plano.viagemId);
  request.input('aba', mssql.Int, plano.idAbaposto);
  request.input('detalheId', mssql.Int, l.detalheId);
  request.input('placa', mssql.VarChar(8), plano.abastec.placa);
  request.input('numviag', mssql.VarChar(6), plano.abastec.numviag);
  request.input('numaba', mssql.VarChar(2), plano.abastec.numaba);
  request.input('numdespp', mssql.VarChar(2), plano.desppos.numdespp);
  request.input('nRecriados', mssql.Int, l.recriados.length);
  const novos = l.recriados.map((r, i) => {
    request.input(`novo${i}`, mssql.Int, r.novo);
    request.input(`odo${i}`, mssql.Int, r.odometro ?? null);
    return `@novo${i}`;
  });
  // o odômetro de cada recriado tem de ser o que o bot gravou: se alguém
  // atualizou a previsão, devolver o deslocamento estragaria o valor
  const odometrosMudados = l.recriados
    .map(
      (_, i) => `
    IF NOT EXISTS (
      SELECT 1 FROM GEOPROCESSAMENTO.dbo.ViagemAbastecimentos ${t}
      WHERE ViagemAbastecimentoId = @novo${i} AND (@odo${i} IS NULL OR OdometroPrevisto = @odo${i})
    )
      INSERT INTO @problemas VALUES ('O odômetro previsto de um dos próximos previstos foi alterado depois do bot.');`,
    )
    .join('');

  return `
    DECLARE @problemas TABLE (texto NVARCHAR(400));

    IF NOT EXISTS (SELECT 1 FROM INTEGRATION.${DB_SCHEMA}.lancamento ${t} WHERE id = @id AND status = 'gravado')
      INSERT INTO @problemas VALUES ('O lançamento não está como gravado (já foi desfeito?).');
    IF NOT EXISTS (
      SELECT 1 FROM GEOPROCESSAMENTO.dbo.ViagemAbastecimentos ${t}
      WHERE ViagemAbastecimentoId = @va AND AbastecStatusCodigo = 1
    )
      INSERT INTO @problemas VALUES ('O previsto não está mais associado.');
    IF NOT EXISTS (SELECT 1 FROM FROTA.dbo.viagem ${t} WHERE viagemId = @viagem AND sitviag = 'A')
      INSERT INTO @problemas VALUES ('A viagem não está mais aberta.');
    IF NOT EXISTS (
      SELECT 1 FROM GEOPROCESSAMENTO.dbo.ViagemAbastecDetalhes ${t}
      WHERE ViagemAbastecDetalheId = @detalheId AND ViagemAbastecimentoId = @va AND AbastecId = @aba
    )
      INSERT INTO @problemas VALUES ('A linha do abastecimento gravada pelo bot não existe mais.');
    IF EXISTS (
      SELECT 1 FROM GEOPROCESSAMENTO.dbo.ViagemAbastecDetalhes ${t}
      WHERE ViagemAbastecimentoId = @va AND ViagemAbastecDetalheId <> @detalheId
    )
      INSERT INTO @problemas VALUES ('O previsto tem outras linhas de abastecimento além da gravada pelo bot.');
    IF (
      SELECT COUNT(*) FROM FROTA.dbo.abastec ${t}
      WHERE TBVGM_ID = @va AND id_abaposto = @aba AND placa = @placa AND numviag = @numviag AND numaba = @numaba
    ) <> 1
      INSERT INTO @problemas VALUES ('O registro do abastecimento (FROTA.abastec) não está como o bot gravou.');
    IF (
      SELECT COUNT(*) FROM FROTA.dbo.desppos ${t}
      WHERE TBVGA_ID = @va AND id_abaposto = @aba AND placa = @placa AND numviag = @numviag AND numdespp = @numdespp
    ) <> 1
      INSERT INTO @problemas VALUES ('A despesa (FROTA.desppos) não está como o bot gravou.');
    IF EXISTS (
      SELECT 1 FROM FROTA.dbo.desppos ${t}
      WHERE TBVGA_ID = @va AND id_abaposto = @aba
        AND (confere = 1 OR pagapos = 1 OR datapag IS NOT NULL OR dataconf IS NOT NULL)
    )
      INSERT INTO @problemas VALUES ('A despesa já foi conferida ou paga.');
    IF EXISTS (
      SELECT 1 FROM FROTA.dbo.AbaPosto ${t}
      WHERE id_abaposto = @aba AND NULLIF(RTRIM(idProtheus), '') IS NOT NULL
    )
      INSERT INTO @problemas VALUES ('A despesa já foi para o Protheus (AbaPosto.idProtheus preenchido): precisa ser estornada lá.');
    IF (
      SELECT COUNT(*) FROM GEOPROCESSAMENTO.dbo.ViagemAbastecimentos ${t}
      WHERE ViagemAbastecimentoId IN (${novos.length ? novos.join(', ') : 'NULL'})
        AND AbastecStatusCodigo = 0 AND Ativo = 1
    ) <> @nRecriados
      INSERT INTO @problemas VALUES ('Algum dos próximos previstos que o bot corrigiu já foi vinculado ou apagado.');
    ${odometrosMudados}
  `;
};

// ----------------------------------------------------------------------

/** O que o desfazer faria, sem gravar nada. */
export const conferirLancamento = async (id: number): Promise<Conferencia> => {
  const lancamento = await getLancamento(id);
  if (!lancamento) {
    throw new FluxuError({
      status: 404,
      message: `(conferirLancamento) Lançamento ${id} não encontrado.`,
    });
  }
  const request = await getSqlServerRequest(QUERY_TIMEOUT_MS);
  const sql = sqlConferencia(request, lancamento, false);
  const result = await request.query<{ texto: string }>(
    `${sql} SELECT texto FROM @problemas;`,
  );
  return {
    lancamento,
    problemas: result.recordset.map((r) => r.texto),
  };
};

/**
 * Desfaz o lançamento numa transação: confere tudo de novo com trava, apaga
 * a despesa, o abastec e a linha do abastecimento, volta o previsto a
 * pendente, devolve o odômetro dos próximos previstos que o bot corrigiu e
 * marca o lançamento e a liberação como desfeitos (a liberação desfeita não
 * é gravada de novo).
 *
 * Os próximos previstos voltam com o mesmo id que o bot deu a eles: só o
 * odômetro é devolvido, sem apagar e recriar (a tela não tem desfazer para
 * copiar).
 */
export const desfazerLancamento = async (id: number): Promise<void> => {
  const fnName = 'desfazerLancamento';
  if (ENV.BOT_DRY_RUN) {
    throw new FluxuError({
      status: 500,
      message: `(${fnName}) BOT_DRY_RUN ligado: o bot não grava no legado.`,
    });
  }

  const lancamento = await getLancamento(id);
  if (!lancamento) {
    throw new FluxuError({
      status: 404,
      message: `(${fnName}) Lançamento ${id} não encontrado.`,
    });
  }

  const client = await getSqlServerClient();
  const transaction = new mssql.Transaction(client);
  await transaction.begin();

  try {
    const request = new mssql.Request(transaction);
    const sql = sqlConferencia(request, lancamento, true);
    request.input('difKm', mssql.Int, lancamento.plano.difKm);
    // a justificativa que o bot gravou (planos antigos não têm): volta a de antes
    request.input(
      'justGravada',
      mssql.VarChar(8000),
      lancamento.plano.justificativa ?? null,
    );
    request.input(
      'justAnterior',
      mssql.VarChar(8000),
      lancamento.plano.justificativaAnterior ?? null,
    );
    const novos = lancamento.recriados.map((_, i) => `@novo${i}`);

    await request.query(`
      SET XACT_ABORT ON;
      ${sql}
      IF EXISTS (SELECT 1 FROM @problemas)
      BEGIN
        DECLARE @primeiro NVARCHAR(400) = (SELECT TOP 1 texto FROM @problemas);
        RAISERROR(@primeiro, 16, 1);
        RETURN;
      END

      DELETE FROM FROTA.dbo.desppos
      WHERE TBVGA_ID = @va AND id_abaposto = @aba AND placa = @placa AND numviag = @numviag AND numdespp = @numdespp;
      IF @@ROWCOUNT <> 1 RAISERROR('desppos: esperada 1 linha', 16, 1);

      DELETE FROM FROTA.dbo.abastec
      WHERE TBVGM_ID = @va AND id_abaposto = @aba AND placa = @placa AND numviag = @numviag AND numaba = @numaba;
      IF @@ROWCOUNT <> 1 RAISERROR('abastec: esperada 1 linha', 16, 1);

      DELETE FROM GEOPROCESSAMENTO.dbo.ViagemAbastecDetalhes
      WHERE ViagemAbastecDetalheId = @detalheId;
      IF @@ROWCOUNT <> 1 RAISERROR('ViagemAbastecDetalhes: esperada 1 linha', 16, 1);

      UPDATE GEOPROCESSAMENTO.dbo.ViagemAbastecimentos
      SET AbastecStatusCodigo = 0, AbastecStatusDescricao = 'PENDENTE',
          Justificativa = CASE WHEN @justGravada IS NULL THEN Justificativa ELSE @justAnterior END
      WHERE ViagemAbastecimentoId = @va;

      UPDATE GEOPROCESSAMENTO.dbo.ViagemAbastecimentos
      SET OdometroPrevisto = OdometroPrevisto - @difKm
      WHERE ViagemAbastecimentoId IN (${novos.length ? novos.join(', ') : 'NULL'});

      UPDATE INTEGRATION.${DB_SCHEMA}.lancamento
      SET status = 'desfeito', desfeito_em = GETDATE()
      WHERE id = @id;

      UPDATE INTEGRATION.${DB_SCHEMA}.vinculo_liberado
      SET status = 'desfeito', processado_em = GETDATE()
      WHERE viagem_abastecimento_id = @va AND lancamento_id = @id;
    `);

    await transaction.commit();
  } catch (error) {
    // num deadlock o servidor já desfez; o rollback falharia e esconderia a causa
    await transaction.rollback().catch(() => undefined);
    throw new FluxuError({
      status: 500,
      message: `(${fnName}) Could not undo lancamento ${id}.`,
      error,
    });
  }
};
