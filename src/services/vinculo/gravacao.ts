import { ENV } from '../../env';
import { FluxuError } from '../../utils/error';
import {
  getSqlServerClient,
  getSqlServerRequest,
  mssql,
} from '../../utils/sqlServer';
import { DB_SCHEMA } from '../common';
import {
  CITEMPOS_DIESEL,
  PENDENCIA_CONFIRMADA,
  QUERY_TIMEOUT_MS,
} from './constants';

// ----------------------------------------------------------------------
// Gravação do vínculo no legado, reproduzindo o que a tela grava (capturas
// em docs/mapeamento-vinculo-abastecimento.md). Só grava o que alguém liberou
// no painel (trip_fuel.vinculo_liberado; ver liberacao.ts) e só com o dry run
// desligado. A simulação (scripts/simularGravacao.ts) compara o plano com o
// que o operador gravou.
// ----------------------------------------------------------------------

/** Tudo que o plano precisa de um par previsto + abastecimento. */
export type ContextoGravacao = {
  viagemAbastecimentoId: number;
  viagemId: number;
  sequencia: number | null;
  nomePosto: string | null;
  litrosPrevisto: number | null;
  kmPrevisto: number | null;
  odometroPrevisto: number | null;
  placa: string;
  numviag: string;
  /** início da viagem no FROTA (`viagem.dtsmj1`), o que a tela grava em `desppos.dataviag` */
  dataViagem: Date;
  /** maior número de ARLA (51, 52...) já lançado na viagem, fora este abastecimento */
  maxNumero: number | null;
  peso: number | null;
  idAbaposto: number;
  data: Date;
  hora: string;
  codposto: string;
  litros: number;
  odometro: number;
  dataHora: Date;
  preco: number | null;
  percIcms: number | null;
};

/** As linhas que a tela grava num vínculo de diesel. */
export type PlanoGravacao = {
  viagemAbastecimentoId: number;
  viagemId: number;
  sequencia: number;
  idAbaposto: number;
  /** quanto o odômetro dos próximos previstos da viagem é deslocado */
  difKm: number;
  detalhe: {
    ViagemAbastecimentoId: number;
    LitroAbastec: number;
    DataAbastecimento: Date;
    TipoAbastecimento: number;
    AbastecId: number;
    Odometro: number;
    TipoCombustivel: number;
    PendenciaConfirmada: boolean;
    VistoOperacional: boolean;
    VistoSupervisor: boolean;
    DivergenciaConsumoTotal: boolean;
  };
  abastec: {
    placa: string;
    numviag: string;
    numaba: string;
    codpos: string;
    posto: string;
    codpos1: string;
    posto1: string;
    data: Date;
    kmgasto: number | null;
    ltgasto: number | null;
    ltgasto1: number;
    peso: number | null;
    veloc: number;
    horalt: string;
    TBVGM_ID: number;
    id_abaposto: number;
  };
  desppos: {
    placa: string;
    numviag: string;
    numdespp: string;
    codposto: string;
    citempos: string;
    dtdespp: Date;
    vldespp: number;
    pagapos: boolean;
    quantpos: number;
    velopos: number;
    dataviag: Date;
    confere: boolean;
    virada: boolean;
    horadespp: string;
    TBVGA_ID: number;
    id_abaposto: number;
    diftelemetria: boolean;
    vldesppsemicms: number | null;
  };
};

// ----------------------------------------------------------------------

/** 2 parameters per pair, far below the 2100 limit of a request */
const PARES_POR_LOTE = 500;

/** Lê o previsto, a viagem, o abastecimento e o preço de cada par. */
export const getContextoGravacao = async (
  pares: { viagemAbastecimentoId: number; idAbaposto: number }[],
): Promise<ContextoGravacao[]> => {
  if (pares.length === 0) return [];

  try {
    const contextos: ContextoGravacao[] = [];
    for (let i = 0; i < pares.length; i += PARES_POR_LOTE) {
      const lote = pares.slice(i, i + PARES_POR_LOTE);
      const request = await getSqlServerRequest(QUERY_TIMEOUT_MS);
      request.input('citempos', mssql.VarChar(2), CITEMPOS_DIESEL);
      const values = lote
        .map((p, j) => {
          request.input(`va${j}`, mssql.Int, p.viagemAbastecimentoId);
          request.input(`aba${j}`, mssql.Int, p.idAbaposto);
          return `(@va${j}, @aba${j})`;
        })
        .join(', ');

      const result = await request.query<ContextoGravacao>(`
        SELECT
          va.ViagemAbastecimentoId       AS viagemAbastecimentoId,
          va.ViagemId                    AS viagemId,
          va.SequenciaAbastec            AS sequencia,
          va.NomePosto                   AS nomePosto,
          va.CalcLitroPrevisto           AS litrosPrevisto,
          va.PrevKmUltimoAbastecimento   AS kmPrevisto,
          va.OdometroPrevisto            AS odometroPrevisto,
          RTRIM(v.placa)                 AS placa,
          v.numviag                      AS numviag,
          v.dtsmj1                       AS dataViagem,
          numeros.maxNumero              AS maxNumero,
          g.PesoTotal                    AS peso,
          a.id_abaposto                  AS idAbaposto,
          a.data                         AS data,
          RTRIM(a.hora)                  AS hora,
          a.codposto                     AS codposto,
          a.litros                       AS litros,
          a.odometro                     AS odometro,
          a.dataHora                     AS dataHora,
          preco.vlitem                   AS preco,
          preco.percicms                 AS percIcms
        FROM (VALUES ${values}) AS p (va, aba)
        JOIN GEOPROCESSAMENTO.dbo.ViagemAbastecimentos va ON va.ViagemAbastecimentoId = p.va
        JOIN GEOPROCESSAMENTO.dbo.Viagens g ON g.ViagemId = va.ViagemId
        JOIN FROTA.dbo.viagem v ON v.viagemId = va.ViagemId
        JOIN FROTA.dbo.AbaPosto a ON a.id_abaposto = p.aba
        OUTER APPLY (
          SELECT MAX(CASE WHEN n.numero <> '' AND n.numero NOT LIKE '%[^0-9]%'
                          AND CAST(n.numero AS INT) >= 51
                          THEN CAST(n.numero AS INT) END) AS maxNumero
          FROM (
            SELECT RTRIM(x.numaba) AS numero FROM FROTA.dbo.abastec x
            WHERE x.placa = v.placa AND x.numviag = v.numviag AND (x.id_abaposto IS NULL OR x.id_abaposto <> p.aba)
            UNION ALL
            SELECT RTRIM(x.numdespp) FROM FROTA.dbo.desppos x
            WHERE x.placa = v.placa AND x.numviag = v.numviag AND (x.id_abaposto IS NULL OR x.id_abaposto <> p.aba)
          ) n
        ) numeros
        OUTER APPLY (
          SELECT TOP 1 i.vlitem, i.percicms
          FROM FROTA.dbo.itempos i
          WHERE i.codposto = a.codposto AND i.citempos = @citempos AND i.datalim <= a.data
          ORDER BY i.datalim DESC
        ) preco
      `);
      contextos.push(...result.recordset);
    }
    return contextos;
  } catch (error) {
    throw new FluxuError({
      status: 500,
      message: '(getContextoGravacao) Could not read the data to write.',
      error,
    });
  }
};

/**
 * Monta as linhas que a tela gravaria. Regras tiradas das capturas e do
 * histórico:
 * - `numdespp` = sequência do previsto com 2 dígitos; `numaba` = a sequência,
 *   ou o maior número de ARLA já lançado na viagem + 1 se for maior (ARLA 51
 *   antes do diesel: o diesel vira 52). Em 943 vínculos de 10 dias
 *   (23/11/2026): 670 sem ARLA e 223 com ARLA = sequência, 29 = ARLA + 1, 3
 *   com 52 sem explicação. A ordem (ARLA antes ou depois do diesel) não fica
 *   no banco, então a regra é deduzida (não verificado na simulação);
 * - `dataviag` = `FROTA.viagem.dtsmj1` (943 de 943);
 * - `posto` = nome do posto do previsto cortado em 10;
 * - `kmgasto`/`ltgasto` = km e litros previstos; `ltgasto1` = litros reais;
 * - odômetro do abastecimento em `veloc`/`velopos`;
 * - `vldespp` = litros × preço do posto (`itempos`) na data do abastecimento,
 *   como os jobs CalculaPrecoAbastecimentosDesppos e ValorPosto_... recalculam;
 * - sem linha de telemetria (`diftelemetria` = 0), como em 69% dos vínculos.
 * Campos que a tela preenche em parte dos casos (`kmgasto1`, `media1`,
 * `kmpos`) ficam vazios, como na LTW8D26 e na TKQ1A38.
 */
export const montarPlano = (
  c: ContextoGravacao,
): { plano: PlanoGravacao } | { erro: string } => {
  if (c.sequencia === null) return { erro: 'previsto sem sequência' };
  if (c.odometroPrevisto === null) return { erro: 'previsto sem odômetro' };
  if (c.preco === null)
    return { erro: `posto ${c.codposto} sem preço de diesel` };

  const numdespp = String(c.sequencia).padStart(2, '0');
  const numaba = String(Math.max(c.sequencia, (c.maxNumero ?? 0) + 1)).padStart(
    2,
    '0',
  );
  const posto = (c.nomePosto ?? '').slice(0, 10);
  const vldespp = c.litros * c.preco;

  return {
    plano: {
      viagemAbastecimentoId: c.viagemAbastecimentoId,
      viagemId: c.viagemId,
      sequencia: c.sequencia,
      idAbaposto: c.idAbaposto,
      difKm: c.odometro - c.odometroPrevisto,
      detalhe: {
        ViagemAbastecimentoId: c.viagemAbastecimentoId,
        LitroAbastec: c.litros,
        DataAbastecimento: c.dataHora,
        TipoAbastecimento: 2,
        AbastecId: c.idAbaposto,
        Odometro: c.odometro,
        TipoCombustivel: Number(CITEMPOS_DIESEL),
        PendenciaConfirmada: PENDENCIA_CONFIRMADA,
        VistoOperacional: false,
        VistoSupervisor: false,
        DivergenciaConsumoTotal: false,
      },
      abastec: {
        placa: c.placa,
        numviag: c.numviag,
        numaba,
        codpos: c.codposto,
        posto,
        codpos1: c.codposto,
        posto1: posto,
        data: c.data,
        kmgasto: c.kmPrevisto,
        ltgasto: c.litrosPrevisto,
        ltgasto1: c.litros,
        peso: c.peso,
        veloc: c.odometro,
        horalt: c.hora,
        TBVGM_ID: c.viagemAbastecimentoId,
        id_abaposto: c.idAbaposto,
      },
      desppos: {
        placa: c.placa,
        numviag: c.numviag,
        numdespp,
        codposto: c.codposto,
        citempos: CITEMPOS_DIESEL,
        dtdespp: c.data,
        vldespp,
        pagapos: false,
        quantpos: c.litros,
        velopos: c.odometro,
        dataviag: c.dataViagem,
        confere: false,
        virada: false,
        horadespp: c.hora,
        TBVGA_ID: c.viagemAbastecimentoId,
        id_abaposto: c.idAbaposto,
        diftelemetria: false,
        vldesppsemicms:
          c.percIcms === null ? null : vldespp * (1 - c.percIcms / 100),
      },
    },
  };
};

// ----------------------------------------------------------------------

/** Colunas do previsto copiadas quando a tela o recria (sem a identidade). */
const COLUNAS_PREVISTO = [
  'PostoId',
  'ViagemId',
  'NomePosto',
  'Placa',
  'Ativo',
  'ValorFixoAbastecimento',
  'PontoProximo',
  'ConsumoLtsAteproxPonto',
  'InicioProxPontoConsumoCombustivel',
  'VolumeTanqueTotal',
  'VolumeTanqueEntradaViagem',
  'CalcLitroPrevisto',
  'KmAteProxPonto',
  'InicioProxPontoKmDistancia',
  'TipoCombustivel',
  'TipoAbastecimento',
  'FaixaRotaId',
  'PrevKmUltimoAbastecimento',
  'PrevConsumoUltimoAbastecimento',
  'Justificativa',
  'SequenciaAbastec',
  'JustificativaOperacional',
  'JustificativaSupervisor',
  'CalcLitroAjustado',
  'AbastecStatusCodigo',
  'AbastecStatusDescricao',
  'OdometroPrevisto',
  'ConvenioId',
];

/**
 * Grava um vínculo no legado, numa transação que cobre FROTA e
 * GEOPROCESSAMENTO e registra tudo em trip_fuel.lancamento. Antes de gravar,
 * relê com trava se a liberação continua de pé para o mesmo abastecimento, se
 * o previsto continua pendente, se o abastecimento continua livre e se o
 * número da despesa está livre: o operador pode ter vinculado no meio.
 * Qualquer divergência desfaz tudo.
 *
 * Os próximos previstos pendentes da viagem são apagados e recriados com o
 * odômetro deslocado, como a tela fez na TKQ1A38/263 (com um só previsto
 * seguinte; com mais de um, não verificado). Uma liberação de um deles fica
 * recusada: o id mudou e o odômetro também, então alguém libera de novo.
 *
 * Devolve o id do lançamento.
 */
export const gravarVinculo = async (plano: PlanoGravacao): Promise<number> => {
  const fnName = 'gravarVinculo';
  if (ENV.BOT_DRY_RUN) {
    throw new FluxuError({
      status: 500,
      message: `(${fnName}) BOT_DRY_RUN ligado: o bot não grava no legado.`,
    });
  }

  const client = await getSqlServerClient();
  const transaction = new mssql.Transaction(client);
  await transaction.begin();

  try {
    const request = new mssql.Request(transaction);
    const { detalhe: d, abastec: a, desppos: p } = plano;
    request.input('va', mssql.Int, plano.viagemAbastecimentoId);
    request.input('viagem', mssql.Int, plano.viagemId);
    request.input('seq', mssql.Int, plano.sequencia);
    request.input('aba', mssql.Int, plano.idAbaposto);
    request.input('difKm', mssql.Int, plano.difKm);
    request.input('placa', mssql.VarChar(8), a.placa);
    request.input('numviag', mssql.VarChar(6), a.numviag);
    request.input('numaba', mssql.VarChar(2), a.numaba);
    request.input('numdespp', mssql.VarChar(2), p.numdespp);

    // valores do plano (a conferência do passo 1 também usa)
    request.input('d_litros', mssql.Float, d.LitroAbastec);
    request.input('d_data', mssql.DateTime, d.DataAbastecimento);
    request.input('d_tipo', mssql.Int, d.TipoAbastecimento);
    request.input('d_odo', mssql.Int, d.Odometro);
    request.input('d_comb', mssql.Int, d.TipoCombustivel);
    request.input('d_pend', mssql.Bit, d.PendenciaConfirmada);
    request.input('d_vop', mssql.Bit, d.VistoOperacional);
    request.input('d_vsup', mssql.Bit, d.VistoSupervisor);
    request.input('d_div', mssql.Bit, d.DivergenciaConsumoTotal);

    request.input('a_codpos', mssql.VarChar(3), a.codpos);
    request.input('a_posto', mssql.VarChar(10), a.posto);
    request.input('a_data', mssql.DateTime, a.data);
    request.input('a_kmgasto', mssql.Float, a.kmgasto);
    request.input('a_ltgasto', mssql.Float, a.ltgasto);
    request.input('a_ltgasto1', mssql.Float, a.ltgasto1);
    request.input('a_peso', mssql.Float, a.peso);
    request.input('a_veloc', mssql.Int, a.veloc);
    request.input('a_hora', mssql.VarChar(5), a.horalt);
    request.input('p_citempos', mssql.VarChar(2), p.citempos);
    request.input('p_vldespp', mssql.Float, p.vldespp);
    request.input('p_dataviag', mssql.DateTime, p.dataviag);
    request.input('p_semicms', mssql.Float, p.vldesppsemicms);

    // 1. confere com trava; qualquer RAISERROR rejeita a consulta e o catch
    // desfaz a transação inteira. As buscas por abastecimento vão pela placa: abastec e desppos
    // não têm índice em id_abaposto, e sem a placa a trava pegaria a tabela
    // toda (a tela de todas as placas esperaria o commit)
    await request.query(`
      SET XACT_ABORT ON;
      IF NOT EXISTS (
        SELECT 1 FROM INTEGRATION.${DB_SCHEMA}.vinculo_liberado WITH (UPDLOCK, HOLDLOCK)
        WHERE viagem_abastecimento_id = @va AND id_abaposto = @aba AND status = 'liberado'
      )
        RAISERROR('liberação cancelada ou para outro abastecimento', 16, 1);
      IF NOT EXISTS (
        SELECT 1 FROM GEOPROCESSAMENTO.dbo.ViagemAbastecimentos WITH (UPDLOCK, HOLDLOCK)
        WHERE ViagemAbastecimentoId = @va AND ViagemId = @viagem AND AbastecStatusCodigo = 0 AND Ativo = 1
      )
        RAISERROR('previsto não está mais pendente', 16, 1);
      IF EXISTS (
        SELECT 1 FROM GEOPROCESSAMENTO.dbo.ViagemAbastecimentos WITH (UPDLOCK, HOLDLOCK)
        WHERE ViagemId = @viagem AND AbastecStatusCodigo = 0 AND Ativo = 1 AND SequenciaAbastec < @seq
      )
        RAISERROR('há previsto anterior pendente na viagem', 16, 1);
      IF NOT EXISTS (
        SELECT 1 FROM FROTA.dbo.viagem WITH (UPDLOCK, HOLDLOCK)
        WHERE viagemId = @viagem AND sitviag = 'A'
      )
        RAISERROR('viagem não está mais aberta', 16, 1);
      IF NOT EXISTS (
        SELECT 1 FROM GEOPROCESSAMENTO.dbo.Viagens WITH (UPDLOCK, HOLDLOCK)
        WHERE ViagemId = @viagem AND ISNULL(isCancelado, 0) = 0
      )
        RAISERROR('viagem cancelada', 16, 1);
      IF NOT EXISTS (
        SELECT 1 FROM FROTA.dbo.AbaPosto WITH (UPDLOCK, HOLDLOCK)
        WHERE placa = @placa AND id_abaposto = @aba AND citempos = @p_citempos
          AND codposto = @a_codpos AND ABS(litros - @a_ltgasto1) < 0.01
      )
        RAISERROR('o abastecimento mudou (placa, posto, combustível ou litros)', 16, 1);
      IF EXISTS (SELECT 1 FROM GEOPROCESSAMENTO.dbo.ViagemAbastecDetalhes WITH (UPDLOCK, HOLDLOCK) WHERE TipoAbastecimento = 2 AND AbastecId = @aba)
        OR EXISTS (SELECT 1 FROM FROTA.dbo.desppos WITH (UPDLOCK, HOLDLOCK) WHERE placa = @placa AND id_abaposto = @aba)
        OR EXISTS (SELECT 1 FROM FROTA.dbo.abastec WITH (UPDLOCK, HOLDLOCK) WHERE placa = @placa AND id_abaposto = @aba)
        RAISERROR('abastecimento já vinculado', 16, 1);
      IF EXISTS (SELECT 1 FROM FROTA.dbo.abastec WITH (UPDLOCK, HOLDLOCK) WHERE placa = @placa AND numviag = @numviag AND numaba = @numaba)
        OR EXISTS (SELECT 1 FROM FROTA.dbo.desppos WITH (UPDLOCK, HOLDLOCK) WHERE placa = @placa AND numviag = @numviag AND numdespp = @numdespp)
        RAISERROR('número do abastecimento já usado na viagem', 16, 1);
    `);

    const gravado = await request.query<{ detalheId: number }>(`
      UPDATE GEOPROCESSAMENTO.dbo.ViagemAbastecimentos
      SET AbastecStatusCodigo = 1, AbastecStatusDescricao = 'ASSOCIADO'
      WHERE ViagemAbastecimentoId = @va;

      DECLARE @detalhe TABLE (id INT);
      INSERT INTO GEOPROCESSAMENTO.dbo.ViagemAbastecDetalhes (
        ViagemAbastecimentoId, LitroAbastec, DataAbastecimento, TipoAbastecimento, AbastecId,
        Odometro, TipoCombustivel, PendenciaConfirmada, VistoOperacional, VistoSupervisor,
        DivergenciaConsumoTotal
      )
      OUTPUT INSERTED.ViagemAbastecDetalheId INTO @detalhe
      VALUES (@va, @d_litros, @d_data, @d_tipo, @aba, @d_odo, @d_comb, @d_pend, @d_vop, @d_vsup, @d_div);
      IF NOT EXISTS (SELECT 1 FROM @detalhe) RAISERROR('linha do abastecimento sem id', 16, 1);

      INSERT INTO FROTA.dbo.abastec (
        placa, numviag, numaba, codpos, posto, codpos1, posto1, data,
        kmgasto, ltgasto, ltgasto1, peso, veloc, horalt, TBVGM_ID, id_abaposto
      ) VALUES (
        @placa, @numviag, @numaba, @a_codpos, @a_posto, @a_codpos, @a_posto, @a_data,
        @a_kmgasto, @a_ltgasto, @a_ltgasto1, @a_peso, @a_veloc, @a_hora, @va, @aba
      );

      INSERT INTO FROTA.dbo.desppos (
        placa, numviag, numdespp, codposto, citempos, dtdespp, vldespp, pagapos, quantpos,
        velopos, dataviag, confere, virada, horadespp, TBVGA_ID, id_abaposto, diftelemetria,
        vldesppsemicms
      ) VALUES (
        @placa, @numviag, @numdespp, @a_codpos, @p_citempos, @a_data, @p_vldespp, 0, @a_ltgasto1,
        @a_veloc, @p_dataviag, 0, 0, @a_hora, @va, @aba, 0,
        @p_semicms
      );

      SELECT id AS detalheId FROM @detalhe;
    `);

    // 4. recria os próximos previstos pendentes com o odômetro deslocado
    const colunas = COLUNAS_PREVISTO.join(', ');
    const copia = COLUNAS_PREVISTO.map((c) =>
      c === 'OdometroPrevisto' ? 'OdometroPrevisto + @difKm' : c,
    ).join(', ');
    const recriados = await request.query<{
      antigo: number;
      novo: number;
      odometro: number | null;
    }>(`
      DECLARE @recriados TABLE (antigo INT, novo INT, odometro INT);
      DECLARE @novo TABLE (id INT);
      DECLARE @antigo INT;
      DECLARE proximos CURSOR LOCAL FAST_FORWARD FOR
        SELECT ViagemAbastecimentoId
        FROM GEOPROCESSAMENTO.dbo.ViagemAbastecimentos WITH (UPDLOCK, HOLDLOCK)
        WHERE ViagemId = @viagem AND AbastecStatusCodigo = 0 AND Ativo = 1
          AND SequenciaAbastec > @seq
        ORDER BY SequenciaAbastec;
      OPEN proximos;
      FETCH NEXT FROM proximos INTO @antigo;
      WHILE @@FETCH_STATUS = 0
      BEGIN
        DELETE FROM @novo;
        INSERT INTO GEOPROCESSAMENTO.dbo.ViagemAbastecimentos (${colunas})
        OUTPUT INSERTED.ViagemAbastecimentoId INTO @novo
        SELECT ${copia} FROM GEOPROCESSAMENTO.dbo.ViagemAbastecimentos
        WHERE ViagemAbastecimentoId = @antigo;
        DELETE FROM GEOPROCESSAMENTO.dbo.ViagemAbastecimentos WHERE ViagemAbastecimentoId = @antigo;
        INSERT INTO @recriados
        SELECT @antigo, n.id, v.OdometroPrevisto
        FROM @novo n JOIN GEOPROCESSAMENTO.dbo.ViagemAbastecimentos v ON v.ViagemAbastecimentoId = n.id;
        FETCH NEXT FROM proximos INTO @antigo;
      END
      CLOSE proximos;
      DEALLOCATE proximos;

      UPDATE l
      SET status = 'recusado', processado_em = GETDATE(),
          erro = CONCAT('Previsto recriado pelo vínculo do ', @seq, 'º previsto da viagem, com o odômetro corrigido (novo id ', r.novo, '): liberar de novo.')
      FROM INTEGRATION.${DB_SCHEMA}.vinculo_liberado l
      JOIN @recriados r ON r.antigo = l.viagem_abastecimento_id
      WHERE l.status = 'liberado';

      SELECT antigo, novo, odometro FROM @recriados;
    `);

    // 5. auditoria: o que foi gravado, para conferir e desfazer
    request.input('plano', mssql.NVarChar(mssql.MAX), JSON.stringify(plano));
    const detalheId = gravado.recordset[0]?.detalheId;
    if (!detalheId) throw new Error('linha do abastecimento sem id');
    request.input('detalheId', mssql.Int, detalheId);
    request.input(
      'recriados',
      mssql.NVarChar(mssql.MAX),
      JSON.stringify(recriados.recordset),
    );
    const lancamento = await request.query<{ id: number }>(`
      DECLARE @lancamento TABLE (id INT);
      INSERT INTO INTEGRATION.${DB_SCHEMA}.lancamento (
        viagem_abastecimento_id, id_abaposto, plano, detalhe_id, previstos_recriados
      )
      OUTPUT INSERTED.id INTO @lancamento
      VALUES (@va, @aba, @plano, @detalheId, @recriados);

      UPDATE INTEGRATION.${DB_SCHEMA}.vinculo_liberado
      SET status = 'gravado', erro = NULL, processado_em = GETDATE(),
          lancamento_id = (SELECT id FROM @lancamento)
      WHERE viagem_abastecimento_id = @va;

      SELECT id FROM @lancamento;
    `);

    await transaction.commit();
    return lancamento.recordset[0].id;
  } catch (error) {
    // num deadlock o servidor já desfez; o rollback falharia e esconderia a causa
    await transaction.rollback().catch(() => undefined);
    throw new FluxuError({
      status: 500,
      message: `(${fnName}) Could not write the link of forecast ${plano.viagemAbastecimentoId}.`,
      error,
    });
  }
};
