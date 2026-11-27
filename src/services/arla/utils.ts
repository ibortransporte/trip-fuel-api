import { FluxuError } from '../../utils/error';
import {
  getSqlServerClient,
  getSqlServerRequest,
  mssql,
} from '../../utils/sqlServer';
import { DB_SCHEMA } from '../common';
import {
  CITEMPOS_ARLA,
  CITEMPOS_DIESEL,
  DIAS_ANTES_INICIO,
  JANELA_MAX_DIAS,
  QUERY_TIMEOUT_MS,
} from '../vinculo/constants';

// ----------------------------------------------------------------------
// ARLA lançado em viagem ("Lançar ARLA Em Viagem"). Não tem previsto: a tela
// grava só uma linha no `desppos` (capturas SRU3B20/000464 e SQV6E96/000467,
// 26/11/2026, em docs/mapeamento-vinculo-abastecimento.md). Sem trava na
// tela; a regra do Carlos para o bot é odômetro crescente e sem valor absurdo.
// Sem limite definido para "absurdo", o bot exige o diesel da mesma parada
// (mesmo odômetro) já vinculado: fora disso, exceção.
// ----------------------------------------------------------------------

/** ARLA ainda sem despesa, na viagem aberta mais antiga da placa. */
export type Arla = {
  idAbaposto: number;
  viagemId: number;
  placa: string;
  numviag: string;
  dataHora: Date;
  codposto: string;
  litros: number;
  odometro: number | null;
  valor: number | null;
  /** odômetro do último abastecimento já vinculado da placa antes deste */
  ultimoOdometro: number | null;
  /** diesel da placa com o mesmo odômetro (a mesma parada) */
  dieselMesmaParada: number;
  /** quantos desses já têm despesa */
  dieselVinculado: number;
  /** outros ARLA sem despesa da placa com o mesmo odômetro */
  outrosArla: number;
  /** diesel já vinculado desde o ARLA anterior da placa (base do percentual) */
  litrosDiesel: number | null;
};

export type DecisaoArla = 'vincular' | 'excecao' | 'aguardando';

export type MotivoArla =
  | 'sem_odometro'
  | 'sem_valor'
  | 'sem_diesel_mesma_parada'
  | 'diesel_pendente'
  | 'odometro_menor'
  | 'varios_arla';

export type VinculoArla = {
  arla: Arla;
  decisao: DecisaoArla;
  motivo: MotivoArla | null;
  /** o que a tela grava em `desppos.percentualArlaDiesel` */
  percentual: number | null;
};

// ----------------------------------------------------------------------

/**
 * ARLA sem despesa das placas com viagem aberta. Cada ARLA vai para a viagem
 * aberta mais antiga da placa, a mesma regra do diesel, com a mesma janela
 * de busca (DIAS_ANTES_INICIO, JANELA_MAX_DIAS).
 *
 * As buscas no `abastec`/`desppos` vão pela placa: as duas não têm índice em
 * `id_abaposto`.
 */
export const getArlas = async (): Promise<Arla[]> => {
  try {
    const request = await getSqlServerRequest(QUERY_TIMEOUT_MS);
    request.input('arla', mssql.VarChar(2), CITEMPOS_ARLA);
    request.input('diesel', mssql.VarChar(2), CITEMPOS_DIESEL);
    request.input('diasAntes', mssql.Int, DIAS_ANTES_INICIO);
    request.input('janelaMax', mssql.Int, JANELA_MAX_DIAS);

    const result = await request.query<Arla>(`
      WITH abertas AS (
        SELECT
          v.viagemId, v.placa, v.numviag, g.InicioViagem,
          ROW_NUMBER() OVER (PARTITION BY v.placa ORDER BY g.InicioViagem, g.ViagemId) AS ordem
        FROM FROTA.dbo.viagem v
        JOIN GEOPROCESSAMENTO.dbo.Viagens g ON g.ViagemId = v.viagemId
        WHERE v.sitviag = 'A' AND ISNULL(g.isCancelado, 0) = 0
      )
      SELECT
        a.id_abaposto          AS idAbaposto,
        t.viagemId             AS viagemId,
        RTRIM(t.placa)         AS placa,
        t.numviag              AS numviag,
        a.dataHora             AS dataHora,
        a.codposto             AS codposto,
        a.litros               AS litros,
        a.odometro             AS odometro,
        a.valorAbastec         AS valor,
        ultimo.odometro        AS ultimoOdometro,
        parada.total           AS dieselMesmaParada,
        parada.vinculado       AS dieselVinculado,
        outros.total           AS outrosArla,
        base.litros            AS litrosDiesel
      FROM abertas t
      JOIN FROTA.dbo.AbaPosto a ON a.placa = t.placa
        AND a.dataHora >= CASE
          WHEN DATEADD(DAY, -@diasAntes, t.InicioViagem) > DATEADD(DAY, -@janelaMax, GETDATE())
          THEN DATEADD(DAY, -@diasAntes, t.InicioViagem)
          ELSE DATEADD(DAY, -@janelaMax, GETDATE())
        END
      OUTER APPLY (
        SELECT TOP 1 u.odometro
        FROM FROTA.dbo.AbaPosto u
        WHERE u.placa = a.placa AND u.dataHora < a.dataHora AND u.odometro IS NOT NULL
          AND u.dataHora >= DATEADD(DAY, -@janelaMax, a.dataHora)
          AND EXISTS (SELECT 1 FROM FROTA.dbo.desppos x WHERE x.placa = u.placa AND x.id_abaposto = u.id_abaposto)
        ORDER BY u.dataHora DESC
      ) ultimo
      OUTER APPLY (
        SELECT COUNT(*) AS total, ISNULL(SUM(s.vinculado), 0) AS vinculado
        FROM (
          SELECT CASE WHEN EXISTS (
            SELECT 1 FROM FROTA.dbo.desppos x WHERE x.placa = d.placa AND x.id_abaposto = d.id_abaposto
          ) THEN 1 ELSE 0 END AS vinculado
          FROM FROTA.dbo.AbaPosto d
          WHERE d.placa = a.placa AND d.citempos = @diesel AND d.odometro = a.odometro
            AND d.dataHora >= DATEADD(DAY, -@janelaMax, a.dataHora)
        ) s
      ) parada
      OUTER APPLY (
        SELECT COUNT(*) AS total
        FROM FROTA.dbo.AbaPosto o
        WHERE o.placa = a.placa AND o.citempos = @arla AND o.odometro = a.odometro
          AND o.id_abaposto <> a.id_abaposto
          AND o.dataHora >= DATEADD(DAY, -@janelaMax, a.dataHora)
          AND NOT EXISTS (SELECT 1 FROM FROTA.dbo.desppos x WHERE x.placa = o.placa AND x.id_abaposto = o.id_abaposto)
      ) outros
      OUTER APPLY (
        SELECT MAX(p.dataHora) AS dataHora
        FROM FROTA.dbo.AbaPosto p
        WHERE p.placa = a.placa AND p.citempos = @arla AND p.dataHora < a.dataHora
      ) anterior
      OUTER APPLY (
        SELECT SUM(d.litros) AS litros
        FROM FROTA.dbo.AbaPosto d
        WHERE d.placa = a.placa AND d.citempos = @diesel
          AND d.dataHora > ISNULL(anterior.dataHora, DATEADD(DAY, -@janelaMax, a.dataHora))
          AND (d.dataHora <= a.dataHora OR d.odometro = a.odometro)
          AND EXISTS (SELECT 1 FROM FROTA.dbo.desppos x WHERE x.placa = d.placa AND x.id_abaposto = d.id_abaposto)
      ) base
      WHERE t.ordem = 1
        AND a.citempos = @arla
        AND NOT EXISTS (SELECT 1 FROM FROTA.dbo.desppos x WHERE x.placa = a.placa AND x.id_abaposto = a.id_abaposto)
        AND NOT EXISTS (SELECT 1 FROM FROTA.dbo.abastec x WHERE x.placa = a.placa AND x.id_abaposto = a.id_abaposto)
      ORDER BY t.placa, a.dataHora
    `);
    return result.recordset;
  } catch (error) {
    throw new FluxuError({
      status: 500,
      message: '(getArlas) Could not read the ARLA fuelings.',
      error,
    });
  }
};

// ----------------------------------------------------------------------

/**
 * `percentualArlaDiesel` = litros do ARLA ÷ diesel já vinculado desde o ARLA
 * anterior da placa × 100. Bateu nas duas capturas de 26/11 (o diesel da
 * mesma parada ainda sem despesa ficou de fora); no histórico de novembro a
 * regra bate em ~1/4 dos ARLA, porque depende do que estava vinculado na hora
 * do lançamento (não verificado). Nenhum objeto do FROTA/GEOPROCESSAMENTO lê
 * a coluna.
 */
const getPercentual = (a: Arla): number | null =>
  a.litrosDiesel ? (a.litros / a.litrosDiesel) * 100 : null;

/**
 * Decide cada ARLA. O bot lança o ARLA depois do diesel da mesma parada:
 * assim o diesel entra na base do percentual, e o mesmo odômetro garante que
 * o odômetro do ARLA não é absurdo.
 */
export const decidirArlas = (arlas: Arla[]): VinculoArla[] =>
  arlas.map((arla) => {
    const decidir = (
      decisao: DecisaoArla,
      motivo: MotivoArla | null,
    ): VinculoArla => ({
      arla,
      decisao,
      motivo,
      percentual: getPercentual(arla),
    });

    if (arla.odometro === null) return decidir('excecao', 'sem_odometro');
    if (!arla.valor || arla.valor <= 0) return decidir('excecao', 'sem_valor');
    if (arla.outrosArla > 0) return decidir('excecao', 'varios_arla');
    if (arla.dieselMesmaParada === 0) {
      return decidir('excecao', 'sem_diesel_mesma_parada');
    }
    if (arla.dieselVinculado < arla.dieselMesmaParada) {
      return decidir('aguardando', 'diesel_pendente');
    }
    if (arla.ultimoOdometro !== null && arla.odometro < arla.ultimoOdometro) {
      return decidir('excecao', 'odometro_menor');
    }
    return decidir('vincular', null);
  });

// ----------------------------------------------------------------------

/** 15 parameters per row: 120 rows stay below the 2100 limit of a request */
const ARLAS_POR_LOTE = 120;

/**
 * Grava a decisão de cada ARLA em INTEGRATION.trip_fuel.vinculo_arla (uma
 * linha por abastecimento, atualizada a cada execução enquanto ele está sem
 * despesa). Não escreve no legado.
 */
export const saveArlas = async (
  vinculos: VinculoArla[],
  dryRun: boolean,
): Promise<void> => {
  if (vinculos.length === 0) return;

  const client = await getSqlServerClient();
  const transaction = new mssql.Transaction(client);
  await transaction.begin();

  try {
    for (let i = 0; i < vinculos.length; i += ARLAS_POR_LOTE) {
      const lote = vinculos.slice(i, i + ARLAS_POR_LOTE);
      const request = new mssql.Request(transaction);
      request.input('dryRun', mssql.Bit, dryRun);

      const rows = lote
        .map(({ arla: a, ...v }, j) => {
          const k = `a${j}`;
          request.input(`${k}_aba`, mssql.Int, a.idAbaposto);
          request.input(`${k}_viagem`, mssql.Int, a.viagemId);
          request.input(`${k}_placa`, mssql.VarChar(8), a.placa);
          request.input(`${k}_numviag`, mssql.Char(6), a.numviag);
          request.input(`${k}_data`, mssql.DateTime, a.dataHora);
          request.input(`${k}_posto`, mssql.VarChar(3), a.codposto);
          request.input(`${k}_litros`, mssql.Float, a.litros);
          request.input(`${k}_odo`, mssql.Int, a.odometro);
          request.input(`${k}_valor`, mssql.Float, a.valor);
          request.input(`${k}_ultimo`, mssql.Int, a.ultimoOdometro);
          request.input(`${k}_parada`, mssql.Int, a.dieselMesmaParada);
          request.input(`${k}_vinc`, mssql.Int, a.dieselVinculado);
          request.input(`${k}_perc`, mssql.Float, v.percentual);
          request.input(`${k}_decisao`, mssql.VarChar(12), v.decisao);
          request.input(`${k}_motivo`, mssql.VarChar(30), v.motivo);
          return `(@${k}_aba, @${k}_viagem, @${k}_placa, @${k}_numviag, @${k}_data,
            @${k}_posto, @${k}_litros, @${k}_odo, @${k}_valor, @${k}_ultimo,
            @${k}_parada, @${k}_vinc, @${k}_perc, @${k}_decisao, @${k}_motivo)`;
        })
        .join(', ');

      await request.query(`
        MERGE INTEGRATION.${DB_SCHEMA}.vinculo_arla WITH (HOLDLOCK) AS target
        USING (VALUES ${rows}) AS src (
          id_abaposto, viagem_id, placa, numviag, data_abastecimento,
          codposto, litros, odometro, valor, ultimo_odometro,
          diesel_mesma_parada, diesel_vinculado, percentual, decisao, motivo
        )
        ON target.id_abaposto = src.id_abaposto
        WHEN MATCHED THEN UPDATE SET
          viagem_id = src.viagem_id,
          placa = src.placa,
          numviag = src.numviag,
          data_abastecimento = src.data_abastecimento,
          codposto = src.codposto,
          litros = src.litros,
          odometro = src.odometro,
          valor = src.valor,
          ultimo_odometro = src.ultimo_odometro,
          diesel_mesma_parada = src.diesel_mesma_parada,
          diesel_vinculado = src.diesel_vinculado,
          percentual = src.percentual,
          decisao = src.decisao,
          motivo = src.motivo,
          dry_run = @dryRun,
          verificado_em = GETDATE()
        WHEN NOT MATCHED THEN INSERT (
          id_abaposto, viagem_id, placa, numviag, data_abastecimento,
          codposto, litros, odometro, valor, ultimo_odometro,
          diesel_mesma_parada, diesel_vinculado, percentual, decisao, motivo,
          dry_run
        ) VALUES (
          src.id_abaposto, src.viagem_id, src.placa, src.numviag, src.data_abastecimento,
          src.codposto, src.litros, src.odometro, src.valor, src.ultimo_odometro,
          src.diesel_mesma_parada, src.diesel_vinculado, src.percentual, src.decisao, src.motivo,
          @dryRun
        );
      `);
    }

    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw new FluxuError({
      status: 500,
      message: '(saveArlas) Could not save the ARLA decisions.',
      error,
    });
  }
};
