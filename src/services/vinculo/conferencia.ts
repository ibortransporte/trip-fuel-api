import { FluxuError } from '../../utils/error';
import { getSqlServerRequest, mssql } from '../../utils/sqlServer';
import { DB_SCHEMA } from '../common';
import { QUERY_TIMEOUT_MS } from './constants';
import { PlanoGravacao } from './gravacao';

// ----------------------------------------------------------------------
// Conferência dos vínculos que o bot gravou, depois de cada execução (só
// lê o legado). A tela não respeita as travas do bot: o operador pode
// vincular pela tela um abastecimento que o bot acabou de gravar, ou apagar
// o previsto. A despesa vai para o Protheus em segundos e lá não se desfaz
// (docs/mapeamento-vinculo-abastecimento.md), então o alerta precisa chegar
// rápido. Ele fica em trip_fuel.vinculo_liberado.erro (o painel mostra),
// com a liberação ainda 'gravado'.
// ----------------------------------------------------------------------

/** Os vínculos gravados nesse tanto de dias são conferidos. */
const DIAS_CONFERIDOS = 30;

/** 4 parameters per row, far below the 2100 limit of a request */
const LINHAS_POR_LOTE = 400;

const PREFIXO = 'Alerta:';

type Lancamento = {
  id: number;
  viagemAbastecimentoId: number;
  idAbaposto: number;
  plano: string;
};

type Contagem = {
  id: number;
  despesas: number;
  abastecs: number;
  detalhes: number;
  previstoAssociado: number;
};

const getLancamentos = async (): Promise<Lancamento[]> => {
  const request = await getSqlServerRequest(QUERY_TIMEOUT_MS);
  request.input('dias', mssql.Int, DIAS_CONFERIDOS);
  const result = await request.query<Lancamento>(`
    SELECT id, viagem_abastecimento_id AS viagemAbastecimentoId,
      id_abaposto AS idAbaposto, plano
    FROM INTEGRATION.${DB_SCHEMA}.lancamento
    WHERE status = 'gravado' AND created_at >= DATEADD(DAY, -@dias, GETDATE())
  `);
  return result.recordset;
};

/**
 * Quantas vezes cada abastecimento aparece no legado. As buscas em abastec e
 * desppos vão pela placa: as duas não têm índice em id_abaposto.
 */
const contar = async (lancamentos: Lancamento[]): Promise<Contagem[]> => {
  const contagens: Contagem[] = [];
  for (let i = 0; i < lancamentos.length; i += LINHAS_POR_LOTE) {
    const lote = lancamentos.slice(i, i + LINHAS_POR_LOTE);
    const request = await getSqlServerRequest(QUERY_TIMEOUT_MS);
    const values = lote
      .map((l, j) => {
        const plano = JSON.parse(l.plano) as PlanoGravacao;
        request.input(`id${j}`, mssql.Int, l.id);
        request.input(`placa${j}`, mssql.VarChar(8), plano.abastec.placa);
        request.input(`aba${j}`, mssql.Int, l.idAbaposto);
        request.input(`va${j}`, mssql.Int, l.viagemAbastecimentoId);
        return `(@id${j}, @placa${j}, @aba${j}, @va${j})`;
      })
      .join(', ');
    const result = await request.query<Contagem>(`
      SELECT p.id,
        (SELECT COUNT(*) FROM FROTA.dbo.desppos x
         WHERE x.placa = p.placa AND x.id_abaposto = p.aba) AS despesas,
        (SELECT COUNT(*) FROM FROTA.dbo.abastec x
         WHERE x.placa = p.placa AND x.id_abaposto = p.aba) AS abastecs,
        (SELECT COUNT(*) FROM GEOPROCESSAMENTO.dbo.ViagemAbastecDetalhes x
         WHERE x.TipoAbastecimento = 2 AND x.AbastecId = p.aba) AS detalhes,
        (SELECT COUNT(*) FROM GEOPROCESSAMENTO.dbo.ViagemAbastecimentos x
         WHERE x.ViagemAbastecimentoId = p.va AND x.AbastecStatusCodigo = 1) AS previstoAssociado
      FROM (VALUES ${values}) AS p (id, placa, aba, va)
    `);
    contagens.push(...result.recordset);
  }
  return contagens;
};

/** O texto do alerta, ou null quando o vínculo continua como o bot deixou. */
const textoAlerta = (c: Contagem): string | null => {
  const problemas: string[] = [];
  if (c.despesas > 1) {
    problemas.push(
      `o abastecimento está em ${c.despesas} despesas (possível pagamento em dobro)`,
    );
  }
  if (c.abastecs > 1) {
    problemas.push(`está em ${c.abastecs} linhas do abastec`);
  }
  if (c.detalhes > 1) {
    problemas.push(`está vinculado a ${c.detalhes} previstos`);
  }
  if (c.despesas === 0) problemas.push('a despesa do bot foi apagada');
  if (c.previstoAssociado === 0) {
    problemas.push('o previsto não está mais associado (apagado ou alterado)');
  }
  if (problemas.length === 0) return null;
  return `${PREFIXO} ${problemas.join('; ')}. Conferir no sistema de viagens e no Protheus.`;
};

/**
 * Confere os vínculos gravados e grava (ou limpa) o alerta de cada um na
 * liberação. Devolve quantos estão com alerta.
 */
export const conferirGravados = async (): Promise<number> => {
  const fnName = 'conferirGravados';
  try {
    const lancamentos = await getLancamentos();
    if (lancamentos.length === 0) return 0;

    const contagens = await contar(lancamentos);
    let comAlerta = 0;
    for (const c of contagens) {
      const alerta = textoAlerta(c);
      if (alerta) {
        comAlerta++;
        console.warn(`[Fluxu] (${fnName}) Lançamento ${c.id}: ${alerta}`);
      }
      const request = await getSqlServerRequest(QUERY_TIMEOUT_MS);
      request.input('id', mssql.Int, c.id);
      request.input('alerta', mssql.NVarChar(mssql.MAX), alerta);
      request.input('prefixo', mssql.NVarChar(20), `${PREFIXO}%`);
      // só troca ou limpa o alerta do próprio bot
      await request.query(`
        UPDATE INTEGRATION.${DB_SCHEMA}.vinculo_liberado
        SET erro = @alerta
        WHERE lancamento_id = @id AND status = 'gravado'
          AND (erro IS NULL OR erro LIKE @prefixo)
          AND ISNULL(erro, '') <> ISNULL(@alerta, '')
      `);
    }
    return comAlerta;
  } catch (error) {
    throw new FluxuError({
      status: 500,
      message: `(${fnName}) Could not check the written links.`,
      error,
    });
  }
};
