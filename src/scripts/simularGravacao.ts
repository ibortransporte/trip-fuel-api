import { writeFileSync } from 'fs';
import {
  getContextoGravacao,
  montarPlano,
  PlanoGravacao,
} from '../services/vinculo/gravacao';
import { TOLERANCIA_LITROS } from '../services/vinculo/constants';
import { getSqlServerRequest, mssql } from '../utils/sqlServer';

// ----------------------------------------------------------------------
// Simulação da gravação, só leitura. Para cada vínculo de diesel que o
// operador fez nas viagens dos últimos N dias, monta o plano do bot com o
// mesmo abastecimento e compara, coluna por coluna, com o que a tela gravou.
//
//   npx ts-node --transpile-only src/scripts/simularGravacao.ts [dias] [saida.json]
//
// Compara só os casos que o bot gravaria: um abastecimento no previsto, sem
// linha de telemetria e com os litros dentro da tolerância. As colunas que
// outros processos preenchem depois do vínculo ficam de fora.
// ----------------------------------------------------------------------

const DIAS = Number(process.argv[2] ?? 10);
const SAIDA = process.argv[3] ?? 'captura/simulacao-gravacao.json';
const TIMEOUT_MS = 5 * 60_000;
const PARES_POR_LOTE = 500;
const AMOSTRAS_POR_COLUNA = 5;

/** preenchidas depois do vínculo (conferência e pagamento do posto) */
const COLUNAS_POSTERIORES = new Set(['confere', 'pagapos']);

type Par = { viagemAbastecimentoId: number; idAbaposto: number };
type Linha = Record<string, unknown>;

/** Os vínculos de diesel feitos pelo operador (a linha do abastecimento). */
const getVinculosDoOperador = async (): Promise<Par[]> => {
  const request = await getSqlServerRequest(TIMEOUT_MS);
  request.input('dias', mssql.Int, DIAS);
  const result = await request.query<Par>(`
    SELECT va.ViagemAbastecimentoId AS viagemAbastecimentoId, d.AbastecId AS idAbaposto
    FROM GEOPROCESSAMENTO.dbo.Viagens g
    JOIN GEOPROCESSAMENTO.dbo.ViagemAbastecimentos va ON va.ViagemId = g.ViagemId
    JOIN GEOPROCESSAMENTO.dbo.ViagemAbastecDetalhes d
      ON d.ViagemAbastecimentoId = va.ViagemAbastecimentoId
     AND d.TipoAbastecimento = 2 AND d.TipoCombustivel = 21
    WHERE g.InicioViagem >= DATEADD(DAY, -@dias, GETDATE())
      AND va.AbastecStatusCodigo = 1
  `);
  return result.recordset;
};

/** O que a tela gravou para cada par, nas três tabelas. */
const getGravadoPelaTela = async (pares: Par[]) => {
  const gravado = new Map<string, Linha>();
  for (let i = 0; i < pares.length; i += PARES_POR_LOTE) {
    const lote = pares.slice(i, i + PARES_POR_LOTE);
    const request = await getSqlServerRequest(TIMEOUT_MS);
    const values = lote
      .map((p, j) => {
        request.input(`va${j}`, mssql.Int, p.viagemAbastecimentoId);
        request.input(`aba${j}`, mssql.Int, p.idAbaposto);
        return `(@va${j}, @aba${j})`;
      })
      .join(', ');
    const result = await request.query<Linha>(`
      SELECT 'detalhe' AS tabela, p.va, p.aba, d.ViagemAbastecimentoId, d.LitroAbastec,
        d.DataAbastecimento, d.TipoAbastecimento, d.AbastecId, d.Odometro, d.TipoCombustivel,
        d.PendenciaConfirmada, d.VistoOperacional, d.VistoSupervisor, d.DivergenciaConsumoTotal,
        CAST(CASE WHEN EXISTS (
          SELECT 1 FROM GEOPROCESSAMENTO.dbo.ViagemAbastecDetalhes t
          WHERE t.ViagemAbastecimentoId = p.va AND (t.TipoAbastecimento = 1 OR t.ViagemAbastecDetalheId <> d.ViagemAbastecDetalheId)
        ) THEN 1 ELSE 0 END AS BIT) AS foraDoBot,
        NULL AS placa, NULL AS numviag, NULL AS numaba, NULL AS codpos, NULL AS posto,
        NULL AS codpos1, NULL AS posto1, NULL AS data, NULL AS kmgasto, NULL AS ltgasto,
        NULL AS ltgasto1, NULL AS peso, NULL AS veloc, NULL AS horalt, NULL AS TBVGM_ID,
        NULL AS id_abaposto, NULL AS numdespp, NULL AS codposto, NULL AS citempos,
        NULL AS dtdespp, NULL AS vldespp, NULL AS pagapos, NULL AS quantpos, NULL AS velopos,
        NULL AS dataviag, NULL AS confere, NULL AS virada, NULL AS horadespp, NULL AS TBVGA_ID,
        NULL AS diftelemetria, NULL AS vldesppsemicms
      FROM (VALUES ${values}) AS p (va, aba)
      JOIN GEOPROCESSAMENTO.dbo.ViagemAbastecDetalhes d
        ON d.ViagemAbastecimentoId = p.va AND d.AbastecId = p.aba AND d.TipoAbastecimento = 2
      UNION ALL
      SELECT 'abastec', p.va, p.aba, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
        RTRIM(a.placa), a.numviag, a.numaba, a.codpos, a.posto, a.codpos1, a.posto1, a.data,
        a.kmgasto, a.ltgasto, a.ltgasto1, a.peso, a.veloc, a.horalt, a.TBVGM_ID, a.id_abaposto,
        NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
      FROM (VALUES ${values}) AS p (va, aba)
      JOIN FROTA.dbo.abastec a ON a.TBVGM_ID = p.va AND a.id_abaposto = p.aba
      UNION ALL
      SELECT 'desppos', p.va, p.aba, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
        RTRIM(dp.placa), dp.numviag, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
        NULL, NULL, NULL, dp.id_abaposto, dp.numdespp, dp.codposto, dp.citempos, dp.dtdespp,
        dp.vldespp, dp.pagapos, dp.quantpos, dp.velopos, dp.dataviag, dp.confere, dp.virada,
        dp.horadespp, dp.TBVGA_ID, dp.diftelemetria, dp.vldesppsemicms
      FROM (VALUES ${values}) AS p (va, aba)
      JOIN FROTA.dbo.desppos dp ON dp.TBVGA_ID = p.va AND dp.id_abaposto = p.aba AND dp.citempos = '21'
    `);
    for (const r of result.recordset) {
      gravado.set(`${String(r.tabela)}:${String(r.va)}:${String(r.aba)}`, r);
    }
  }
  return gravado;
};

// ----------------------------------------------------------------------

/** Mesma coisa na tela e no plano: texto sem espaços, número com folga de centavo, data. */
const igual = (coluna: string, tela: unknown, bot: unknown): boolean => {
  const vazio = (v: unknown) => v === null || v === undefined || v === '';
  if (vazio(tela) && vazio(bot)) return true;
  if (vazio(tela) || vazio(bot)) return false;
  if (tela instanceof Date && bot instanceof Date) {
    return tela.getTime() === bot.getTime();
  }
  if (typeof tela === 'number' && typeof bot === 'number') {
    const folga =
      coluna === 'vldespp' || coluna === 'vldesppsemicms' ? 0.02 : 0.01;
    return Math.abs(tela - bot) <= folga;
  }
  if (typeof tela === 'boolean' || typeof bot === 'boolean') {
    return Boolean(tela) === Boolean(bot);
  }
  const texto = (v: unknown) =>
    typeof v === 'string' || typeof v === 'number'
      ? String(v).trim()
      : JSON.stringify(v);
  return texto(tela) === texto(bot);
};

(async () => {
  const pares = await getVinculosDoOperador();
  const contextos = await getContextoGravacao(pares);
  const gravado = await getGravadoPelaTela(pares);

  const placar = new Map<string, { iguais: number; diferentes: number }>();
  const amostras: Record<string, unknown[]> = {};
  const semPlano: Record<string, number> = {};
  let semLinha = 0;
  let foraDoBot = 0;

  for (const c of contextos) {
    const resultado = montarPlano(c);
    if ('erro' in resultado) {
      semPlano[resultado.erro] = (semPlano[resultado.erro] ?? 0) + 1;
      continue;
    }
    const { plano } = resultado;
    const detalheTela = gravado.get(
      `detalhe:${plano.viagemAbastecimentoId}:${plano.idAbaposto}`,
    );
    const litrosFora =
      plano.abastec.ltgasto !== null &&
      Math.round(Math.abs(plano.abastec.ltgasto1 - plano.abastec.ltgasto)) >=
        TOLERANCIA_LITROS;
    if (detalheTela?.foraDoBot || litrosFora) {
      foraDoBot++;
      continue;
    }
    const tabelas: (keyof Pick<
      PlanoGravacao,
      'detalhe' | 'abastec' | 'desppos'
    >)[] = ['detalhe', 'abastec', 'desppos'];
    for (const tabela of tabelas) {
      const tela = gravado.get(
        `${tabela}:${plano.viagemAbastecimentoId}:${plano.idAbaposto}`,
      );
      if (!tela) {
        semLinha++;
        continue;
      }
      for (const [coluna, valorBot] of Object.entries(plano[tabela])) {
        if (COLUNAS_POSTERIORES.has(coluna)) continue;
        const valorTela = tela[coluna];
        // o valor sem ICMS só existe depois que o job das despesas passa
        if (coluna === 'vldesppsemicms' && valorTela === null) continue;
        const chave = `${tabela}.${coluna}`;
        const p = placar.get(chave) ?? { iguais: 0, diferentes: 0 };
        if (igual(coluna, valorTela, valorBot)) {
          p.iguais++;
        } else {
          p.diferentes++;
          const lista = (amostras[chave] ??= []);
          if (lista.length < AMOSTRAS_POR_COLUNA) {
            lista.push({
              previsto: plano.viagemAbastecimentoId,
              abaposto: plano.idAbaposto,
              tela: valorTela,
              bot: valorBot,
            });
          }
        }
        placar.set(chave, p);
      }
    }
  }

  console.log(
    `Vínculos do operador nos últimos ${DIAS} dias: ${pares.length}; com contexto: ${contextos.length}`,
  );
  console.log(
    'Sem plano:',
    semPlano,
    `| fora do que o bot gravaria (telemetria, 2+ abastecimentos, litros fora): ${foraDoBot}`,
    `| linhas da tela não encontradas: ${semLinha}`,
  );
  console.table(
    [...placar].map(([coluna, p]) => ({
      coluna,
      iguais: p.iguais,
      diferentes: p.diferentes,
      pct: `${((100 * p.iguais) / (p.iguais + p.diferentes)).toFixed(1)}%`,
    })),
  );
  writeFileSync(SAIDA, JSON.stringify({ semPlano, amostras }, null, 1));
  console.log(`Amostras das diferenças: ${SAIDA}`);
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
