import { FluxuError } from '../../utils/error';
import {
  getSqlServerClient,
  getSqlServerRequest,
  mssql,
} from '../../utils/sqlServer';
import { DB_SCHEMA } from '../common';
import {
  CITEMPOS_DIESEL,
  DIAS_ANTES_INICIO,
  JANELA_MAX_DIAS,
  QUERY_TIMEOUT_MS,
  TOLERANCIA_KM,
  TOLERANCIA_LITROS,
} from './constants';

// ----------------------------------------------------------------------

/** Previsto pendente de uma viagem aberta (GEOPROCESSAMENTO.dbo.ViagemAbastecimentos). */
export type Previsto = {
  viagemAbastecimentoId: number;
  viagemId: number;
  placa: string;
  numviag: string;
  sequencia: number | null;
  postoId: number | null;
  nomePosto: string | null;
  litrosPrevisto: number | null;
  odometroPrevisto: number | null;
  /** capacidade do tanque do veículo (VolumeTanqueTotal) */
  volumeTanque: number | null;
  inicioViagem: Date;
  viagensAbertas: number;
  /** a placa tem uma viagem aberta mais antiga que esta */
  temViagemAnterior: boolean;
};

/** Abastecimento de diesel ainda sem vínculo (FROTA.dbo.AbaPosto). */
export type Realizado = {
  idAbaposto: number;
  placa: string;
  dataHora: Date;
  postoId: number | null;
  litros: number;
  odometro: number | null;
};

export type Decisao = 'vincular' | 'excecao' | 'aguardando';

export type Motivo =
  | 'litros_acima'
  | 'acima_tanque'
  | 'odometro_fora'
  | 'posto_diferente'
  | 'varios_candidatos'
  | 'sem_odometro_previsto'
  | 'sem_abastecimento'
  | 'viagem_anterior_aberta';

export type Vinculo = {
  previsto: Previsto;
  /** o escolhido, ou o mais próximo quando é exceção */
  realizado: Realizado | null;
  decisao: Decisao;
  motivo: Motivo | null;
  candidatos: number;
  odometroAjustado: number | null;
  difKm: number | null;
  difLitros: number | null;
  /** o que o bot viu para decidir (dump da decisão) */
  detalhe: Detalhe;
};

/** Como cada abastecimento da placa foi visto por um previsto. */
export type Situacao =
  | 'escolhido'
  | 'indicado'
  | 'candidato'
  | 'usado_em_outro_previsto'
  | 'fora_janela'
  | 'sem_odometro'
  | 'outro_posto'
  | 'fora_km'
  | 'nao_avaliado';

export type Detalhe = {
  odometroPrevisto: number | null;
  ajusteKm: number;
  desde: Date | null;
  abastecimentos: {
    id: number;
    data: Date;
    posto: number | null;
    litros: number;
    odometro: number | null;
    difKm: number | null;
    difLitros: number | null;
    situacao: Situacao;
  }[];
};

// ----------------------------------------------------------------------

/** Previstos pendentes das viagens abertas, na ordem da viagem. */
export const getPrevistos = async (): Promise<Previsto[]> => {
  try {
    const request = await getSqlServerRequest(QUERY_TIMEOUT_MS);
    const result = await request.query<Previsto>(`
      SELECT
        va.ViagemAbastecimentoId AS viagemAbastecimentoId,
        va.ViagemId              AS viagemId,
        RTRIM(v.placa)           AS placa,
        v.numviag                AS numviag,
        va.SequenciaAbastec      AS sequencia,
        va.PostoId               AS postoId,
        va.NomePosto             AS nomePosto,
        va.CalcLitroPrevisto     AS litrosPrevisto,
        va.OdometroPrevisto      AS odometroPrevisto,
        va.VolumeTanqueTotal     AS volumeTanque,
        g.InicioViagem           AS inicioViagem,
        (SELECT COUNT(*) FROM FROTA.dbo.viagem v2
          WHERE v2.placa = v.placa AND v2.sitviag = 'A') AS viagensAbertas,
        CAST(CASE WHEN EXISTS (
          SELECT 1 FROM FROTA.dbo.viagem v2
          JOIN GEOPROCESSAMENTO.dbo.Viagens g2 ON g2.ViagemId = v2.viagemId
          WHERE v2.placa = v.placa AND v2.sitviag = 'A'
            AND ISNULL(g2.isCancelado, 0) = 0
            AND (g2.InicioViagem < g.InicioViagem
              OR (g2.InicioViagem = g.InicioViagem AND g2.ViagemId < g.ViagemId))
        ) THEN 1 ELSE 0 END AS BIT) AS temViagemAnterior
      FROM GEOPROCESSAMENTO.dbo.ViagemAbastecimentos va
      JOIN GEOPROCESSAMENTO.dbo.Viagens g ON g.ViagemId = va.ViagemId
      JOIN FROTA.dbo.viagem v ON v.viagemId = va.ViagemId
      WHERE va.AbastecStatusCodigo = 0
        AND va.Ativo = 1
        AND v.sitviag = 'A'
        AND ISNULL(g.isCancelado, 0) = 0
      ORDER BY va.ViagemId, va.SequenciaAbastec, va.ViagemAbastecimentoId
    `);
    return result.recordset;
  } catch (error) {
    throw new FluxuError({
      status: 500,
      message: '(getPrevistos) Could not read the pending forecasts.',
      error,
    });
  }
};

/** A busca de cada placa começa na viagem aberta mais antiga dela. */
const getDesdePorPlaca = (previstos: Previsto[]): Map<string, Date> => {
  const teto = Date.now() - JANELA_MAX_DIAS * 86_400_000;
  const desde = new Map<string, Date>();
  for (const p of previstos) {
    const inicio = Math.max(
      p.inicioViagem.getTime() - DIAS_ANTES_INICIO * 86_400_000,
      teto,
    );
    const atual = desde.get(p.placa);
    if (!atual || inicio < atual.getTime())
      desde.set(p.placa, new Date(inicio));
  }
  return desde;
};

/** 2 parameters per plate, far below the 2100 limit of a request */
const PLACAS_POR_LOTE = 500;

/**
 * Abastecimentos de diesel das placas com previsto pendente que ainda não
 * estão em nenhum vínculo (detalhe, despesa ou abastec).
 */
export const getRealizados = async (
  previstos: Previsto[],
): Promise<Realizado[]> => {
  const desde = Array.from(getDesdePorPlaca(previstos));
  if (desde.length === 0) return [];

  try {
    const realizados: Realizado[] = [];
    for (let i = 0; i < desde.length; i += PLACAS_POR_LOTE) {
      const lote = desde.slice(i, i + PLACAS_POR_LOTE);
      const request = await getSqlServerRequest(QUERY_TIMEOUT_MS);
      request.input('citempos', mssql.VarChar(2), CITEMPOS_DIESEL);
      const values = lote
        .map(([placa, data], j) => {
          request.input(`placa${j}`, mssql.VarChar(8), placa);
          request.input(`desde${j}`, mssql.DateTime, data);
          return `(@placa${j}, @desde${j})`;
        })
        .join(', ');

      const result = await request.query<Realizado>(`
        SELECT
          a.id_abaposto                AS idAbaposto,
          RTRIM(a.placa)               AS placa,
          a.dataHora                   AS dataHora,
          TRY_CAST(a.codposto AS INT)  AS postoId,
          a.litros                     AS litros,
          a.odometro                   AS odometro
        FROM (VALUES ${values}) AS p (placa, desde)
        JOIN FROTA.dbo.AbaPosto a ON a.placa = p.placa AND a.dataHora >= p.desde
        WHERE a.citempos = @citempos
          AND NOT EXISTS (SELECT 1 FROM GEOPROCESSAMENTO.dbo.ViagemAbastecDetalhes d WHERE d.AbastecId = a.id_abaposto)
          AND NOT EXISTS (SELECT 1 FROM FROTA.dbo.desppos dp WHERE dp.id_abaposto = a.id_abaposto)
          AND NOT EXISTS (SELECT 1 FROM FROTA.dbo.abastec ab WHERE ab.id_abaposto = a.id_abaposto)
      `);
      realizados.push(...result.recordset);
    }
    return realizados;
  } catch (error) {
    throw new FluxuError({
      status: 500,
      message: '(getRealizados) Could not read the fuelings.',
      error,
    });
  }
};

// ----------------------------------------------------------------------

/**
 * Casa cada previsto com um abastecimento: mesma placa, mesmo posto, dentro
 * de TOLERANCIA_KM. Os previstos de uma viagem são vistos em sequência, e o
 * odômetro previsto de cada um é corrigido pela diferença acumulada dos
 * vínculos anteriores da mesma viagem, como o legado faz ao recalcular depois
 * de cada vínculo (Carlos, 19/11; confirmado na captura da TKQ1A38/263). Um
 * abastecimento serve a um previsto só.
 *
 * Só a viagem aberta mais antiga da placa recebe vínculo: o operador vincula
 * e encerra sempre por ela (Carlos, 19/11). Os previstos das outras aguardam.
 *
 * `ajustarOdometro: false` desliga a correção acumulada: o teste com o
 * histórico usa, porque lá o odômetro gravado já foi recalculado pela tela.
 */
export const decidirVinculos = (
  previstos: Previsto[],
  realizados: Realizado[],
  { ajustarOdometro = true }: { ajustarOdometro?: boolean } = {},
): Vinculo[] => {
  const desde = getDesdePorPlaca(previstos);
  const realizadosPorPlaca = new Map<string, Realizado[]>();
  for (const r of realizados) {
    const lista = realizadosPorPlaca.get(r.placa) ?? [];
    lista.push(r);
    realizadosPorPlaca.set(r.placa, lista);
  }

  const usados = new Set<number>();
  const ajustePorViagem = new Map<number, number>();
  const vinculos: Vinculo[] = [];

  // previstos já vêm na ordem da viagem (ORDER BY de getPrevistos)
  for (const p of previstos) {
    const ajuste = ajustarOdometro ? (ajustePorViagem.get(p.viagemId) ?? 0) : 0;
    const odometroAjustado = p.odometroPrevisto
      ? p.odometroPrevisto + ajuste
      : null;
    const desdePlaca = desde.get(p.placa) ?? null;
    const daPlaca = realizadosPorPlaca.get(p.placa) ?? [];
    const naJanela = (r: Realizado) =>
      r.dataHora.getTime() >= (desdePlaca?.getTime() ?? 0);
    const livres = daPlaca.filter(
      (r) => !usados.has(r.idAbaposto) && naJanela(r),
    );

    const difKm = (r: Realizado) =>
      r.odometro === null || odometroAjustado === null
        ? null
        : r.odometro - odometroAjustado;
    const difLitros = (r: Realizado) =>
      p.litrosPrevisto === null ? null : r.litros - p.litrosPrevisto;
    const dentroKm = (r: Realizado) => {
      const dif = difKm(r);
      return dif !== null && Math.abs(dif) <= TOLERANCIA_KM;
    };
    const maisProximo = (lista: Realizado[]) =>
      lista.reduce<Realizado | null>((melhor, r) => {
        const dif = difKm(r);
        if (dif === null) return melhor;
        const difMelhor = melhor ? difKm(melhor) : null;
        return difMelhor === null || Math.abs(dif) < Math.abs(difMelhor)
          ? r
          : melhor;
      }, null);

    // dump: todos os abastecimentos da placa e como este previsto viu cada um
    const situacao = (r: Realizado, avaliar: boolean): Situacao => {
      if (usados.has(r.idAbaposto)) return 'usado_em_outro_previsto';
      if (!naJanela(r)) return 'fora_janela';
      if (!avaliar || odometroAjustado === null) return 'nao_avaliado';
      if (r.odometro === null) return 'sem_odometro';
      if (r.postoId !== p.postoId) return 'outro_posto';
      return dentroKm(r) ? 'candidato' : 'fora_km';
    };
    const decidir = (
      v: Omit<
        Vinculo,
        'previsto' | 'odometroAjustado' | 'difKm' | 'difLitros' | 'detalhe'
      >,
      { avaliar = true, escolhido = false } = {},
    ) => {
      const r = v.realizado;
      vinculos.push({
        ...v,
        previsto: p,
        odometroAjustado,
        difKm: r ? difKm(r) : null,
        difLitros: r ? difLitros(r) : null,
        detalhe: {
          odometroPrevisto: p.odometroPrevisto,
          ajusteKm: ajuste,
          desde: desdePlaca,
          abastecimentos: daPlaca.map((a) => ({
            id: a.idAbaposto,
            data: a.dataHora,
            posto: a.postoId,
            litros: a.litros,
            odometro: a.odometro,
            difKm: difKm(a),
            difLitros: difLitros(a),
            situacao:
              r?.idAbaposto === a.idAbaposto
                ? escolhido
                  ? 'escolhido'
                  : 'indicado'
                : situacao(a, avaliar),
          })),
        },
      });
    };

    if (p.temViagemAnterior) {
      decidir(
        {
          realizado: null,
          decisao: 'aguardando',
          motivo: 'viagem_anterior_aberta',
          candidatos: 0,
        },
        { avaliar: false },
      );
      continue;
    }

    if (odometroAjustado === null) {
      decidir({
        realizado: null,
        decisao: 'excecao',
        motivo: 'sem_odometro_previsto',
        candidatos: livres.filter((r) => r.postoId === p.postoId).length,
      });
      continue;
    }

    const mesmoPosto = livres.filter((r) => r.postoId === p.postoId);
    const candidatos = mesmoPosto.filter(dentroKm);

    if (candidatos.length === 1) {
      const [escolhido] = candidatos;
      const dif = difLitros(escolhido);

      // não cabe no tanque: venda errada ou cadastro do veículo errado
      if (p.volumeTanque && escolhido.litros > p.volumeTanque) {
        decidir({
          realizado: escolhido,
          decisao: 'excecao',
          motivo: 'acima_tanque',
          candidatos: 1,
        });
      } else if (
        dif !== null &&
        Math.round(Math.abs(dif)) >= TOLERANCIA_LITROS
      ) {
        decidir({
          realizado: escolhido,
          decisao: 'excecao',
          motivo: 'litros_acima',
          candidatos: 1,
        });
      } else {
        ajustePorViagem.set(p.viagemId, ajuste + (difKm(escolhido) ?? 0));
        decidir(
          {
            realizado: escolhido,
            decisao: 'vincular',
            motivo: null,
            candidatos: 1,
          },
          { escolhido: true },
        );
      }

      // o abastecimento é deste previsto mesmo quando vira exceção: não pode
      // ser oferecido ao próximo
      usados.add(escolhido.idAbaposto);
      continue;
    }

    if (candidatos.length > 1) {
      decidir({
        realizado: maisProximo(candidatos),
        decisao: 'excecao',
        motivo: 'varios_candidatos',
        candidatos: candidatos.length,
      });
      continue;
    }

    if (mesmoPosto.length > 0) {
      decidir({
        realizado: maisProximo(mesmoPosto),
        decisao: 'excecao',
        motivo: 'odometro_fora',
        candidatos: 0,
      });
      continue;
    }

    const outroPosto = livres.filter(dentroKm);
    if (outroPosto.length > 0) {
      decidir({
        realizado: maisProximo(outroPosto),
        decisao: 'excecao',
        motivo: 'posto_diferente',
        candidatos: 0,
      });
      continue;
    }

    // o abastecimento pode ainda não ter acontecido ou não ter chegado
    decidir({
      realizado: null,
      decisao: 'aguardando',
      motivo: 'sem_abastecimento',
      candidatos: 0,
    });
  }

  return vinculos;
};

// ----------------------------------------------------------------------

/**
 * Os abastecimentos que o operador pode escolher ao liberar a exceção de
 * vários candidatos: os do posto previsto dentro da tolerância de km. Vazio
 * nas outras decisões (nelas só o indicado pode ser liberado).
 */
export const getOpcoes = (v: Vinculo): Detalhe['abastecimentos'] =>
  v.motivo === 'varios_candidatos'
    ? v.detalhe.abastecimentos.filter(
        (a) => a.situacao === 'candidato' || a.situacao === 'indicado',
      )
    : [];

/** 22 parameters per row: 80 rows stay below the 2100 limit of a request */
const VINCULOS_POR_LOTE = 80;

/**
 * Grava a decisão de cada previsto em INTEGRATION.trip_fuel.vinculo (uma
 * linha por previsto, atualizada a cada execução enquanto ele está pendente).
 * Não escreve no legado.
 */
export const saveVinculos = async (
  vinculos: Vinculo[],
  dryRun: boolean,
): Promise<void> => {
  if (vinculos.length === 0) return;

  const client = await getSqlServerClient();
  const transaction = new mssql.Transaction(client);
  await transaction.begin();

  try {
    for (let i = 0; i < vinculos.length; i += VINCULOS_POR_LOTE) {
      const lote = vinculos.slice(i, i + VINCULOS_POR_LOTE);
      const request = new mssql.Request(transaction);
      request.input('dryRun', mssql.Bit, dryRun);

      const rows = lote
        .map((v, j) => {
          const { previsto: p, realizado: r } = v;
          const k = `v${j}`;
          request.input(`${k}_va`, mssql.Int, p.viagemAbastecimentoId);
          request.input(`${k}_viagem`, mssql.Int, p.viagemId);
          request.input(`${k}_placa`, mssql.VarChar(8), p.placa);
          request.input(`${k}_numviag`, mssql.Char(6), p.numviag);
          request.input(`${k}_seq`, mssql.Int, p.sequencia);
          request.input(`${k}_posto`, mssql.Int, p.postoId);
          request.input(`${k}_nomePosto`, mssql.VarChar(100), p.nomePosto);
          request.input(`${k}_lPrev`, mssql.Float, p.litrosPrevisto);
          request.input(`${k}_oPrev`, mssql.Int, p.odometroPrevisto);
          request.input(`${k}_oAjust`, mssql.Int, v.odometroAjustado);
          request.input(`${k}_aba`, mssql.Int, r?.idAbaposto ?? null);
          request.input(`${k}_data`, mssql.DateTime, r?.dataHora ?? null);
          request.input(`${k}_postoReal`, mssql.Int, r?.postoId ?? null);
          request.input(`${k}_lReal`, mssql.Float, r?.litros ?? null);
          request.input(`${k}_oReal`, mssql.Int, r?.odometro ?? null);
          request.input(`${k}_difKm`, mssql.Int, v.difKm);
          request.input(`${k}_difL`, mssql.Float, v.difLitros);
          request.input(`${k}_cand`, mssql.Int, v.candidatos);
          request.input(`${k}_abertas`, mssql.Int, p.viagensAbertas);
          request.input(`${k}_decisao`, mssql.VarChar(12), v.decisao);
          request.input(`${k}_motivo`, mssql.VarChar(30), v.motivo);
          const opcoes = getOpcoes(v);
          request.input(
            `${k}_opcoes`,
            mssql.NVarChar(mssql.MAX),
            opcoes.length ? JSON.stringify(opcoes) : null,
          );
          return `(@${k}_va, @${k}_viagem, @${k}_placa, @${k}_numviag, @${k}_seq,
            @${k}_posto, @${k}_nomePosto, @${k}_lPrev, @${k}_oPrev, @${k}_oAjust,
            @${k}_aba, @${k}_data, @${k}_postoReal, @${k}_lReal, @${k}_oReal,
            @${k}_difKm, @${k}_difL, @${k}_cand, @${k}_abertas, @${k}_decisao,
            @${k}_motivo, @${k}_opcoes)`;
        })
        .join(', ');

      await request.query(`
        MERGE INTEGRATION.${DB_SCHEMA}.vinculo WITH (HOLDLOCK) AS target
        USING (VALUES ${rows}) AS src (
          viagem_abastecimento_id, viagem_id, placa, numviag, sequencia,
          posto_id, nome_posto, litros_previsto, odometro_previsto, odometro_ajustado,
          id_abaposto, data_abastecimento, posto_id_realizado, litros_realizado, odometro_realizado,
          dif_km, dif_litros, candidatos, viagens_abertas, decisao,
          motivo, opcoes
        )
        ON target.viagem_abastecimento_id = src.viagem_abastecimento_id
        WHEN MATCHED THEN UPDATE SET
          viagem_id = src.viagem_id,
          placa = src.placa,
          numviag = src.numviag,
          sequencia = src.sequencia,
          posto_id = src.posto_id,
          nome_posto = src.nome_posto,
          litros_previsto = src.litros_previsto,
          odometro_previsto = src.odometro_previsto,
          odometro_ajustado = src.odometro_ajustado,
          id_abaposto = src.id_abaposto,
          data_abastecimento = src.data_abastecimento,
          posto_id_realizado = src.posto_id_realizado,
          litros_realizado = src.litros_realizado,
          odometro_realizado = src.odometro_realizado,
          dif_km = src.dif_km,
          dif_litros = src.dif_litros,
          candidatos = src.candidatos,
          viagens_abertas = src.viagens_abertas,
          decisao = src.decisao,
          motivo = src.motivo,
          opcoes = src.opcoes,
          dry_run = @dryRun,
          verificado_em = GETDATE()
        WHEN NOT MATCHED THEN INSERT (
          viagem_abastecimento_id, viagem_id, placa, numviag, sequencia,
          posto_id, nome_posto, litros_previsto, odometro_previsto, odometro_ajustado,
          id_abaposto, data_abastecimento, posto_id_realizado, litros_realizado, odometro_realizado,
          dif_km, dif_litros, candidatos, viagens_abertas, decisao,
          motivo, opcoes, dry_run
        ) VALUES (
          src.viagem_abastecimento_id, src.viagem_id, src.placa, src.numviag, src.sequencia,
          src.posto_id, src.nome_posto, src.litros_previsto, src.odometro_previsto, src.odometro_ajustado,
          src.id_abaposto, src.data_abastecimento, src.posto_id_realizado, src.litros_realizado, src.odometro_realizado,
          src.dif_km, src.dif_litros, src.candidatos, src.viagens_abertas, src.decisao,
          src.motivo, src.opcoes, @dryRun
        );
      `);
    }

    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw new FluxuError({
      status: 500,
      message: '(saveVinculos) Could not save the decisions.',
      error,
    });
  }
};
