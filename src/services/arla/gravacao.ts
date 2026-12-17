import { ENV } from '../../env';
import { FluxuError } from '../../utils/error';
import {
  getSqlServerClient,
  getSqlServerRequest,
  mssql,
} from '../../utils/sqlServer';
import { DB_SCHEMA } from '../common';
import {
  CITEMPOS_ARLA,
  NUMDESPP_ARLA_INICIAL,
  QUERY_TIMEOUT_MS,
} from '../vinculo/constants';
import { MotivoArla, VinculoArla } from './utils';

// ----------------------------------------------------------------------
// Gravação do ARLA no legado, reproduzindo o "Lançar ARLA Em Viagem" (só uma
// linha no `desppos`; capturas SRU3B20/000464 e SQV6E96/000467). Só grava o
// que está liberado (trip_fuel.arla_liberado) e só com o dry run desligado:
// - origem 'automatico' (o próprio bot, com bot_controle.automatico ligado)
//   ou 'manual' (alguém no painel): só se a decisão continua "vincular";
// - origem 'excecao' (alguém liberou uma exceção no painel): só se continua
//   uma exceção liberável (MOTIVOS_ARLA_LIBERAVEIS) ou virou "vincular".
// ----------------------------------------------------------------------

/**
 * Exceções de ARLA que alguém pode liberar no painel. Em decidirArlas elas vêm
 * depois de tudo que impede gravar (dado faltando, diesel pendente, viagem não
 * encontrada), então o ARLA já tem viagem, odômetro e valor.
 */
export const MOTIVOS_ARLA_LIBERAVEIS: MotivoArla[] = [
  'varios_arla',
  'litros_acima',
  'odometro_menor',
];

const NOME_AUTOMATICO = 'Bot (automático)';

type Liberacao = {
  idAbaposto: number;
  origem: 'manual' | 'automatico' | 'excecao';
};

/** A linha que a tela grava no `desppos` para um ARLA. */
export type PlanoArla = {
  idAbaposto: number;
  viagemId: number;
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
    confere: boolean;
    virada: boolean;
    horadespp: string;
    id_abaposto: number;
    diftelemetria: boolean;
    /** vazio sem diesel vinculado desde o ARLA anterior (a tela também deixa) */
    percentualArlaDiesel: number | null;
  };
};

type ContextoArla = {
  data: Date;
  hora: string;
  codposto: string;
  litros: number;
  odometro: number | null;
  valor: number | null;
  /** maior `numdespp` de ARLA já lançado na viagem */
  maxNumero: number | null;
};

type Resultado = 'recusado' | 'erro';

// ----------------------------------------------------------------------

const getContextoArla = async (
  v: VinculoArla,
): Promise<ContextoArla | null> => {
  const request = await getSqlServerRequest(QUERY_TIMEOUT_MS);
  request.input('aba', mssql.Int, v.arla.idAbaposto);
  request.input('placa', mssql.VarChar(8), v.arla.placa);
  request.input('numviag', mssql.VarChar(6), v.arla.numviag);
  request.input('arla', mssql.VarChar(2), CITEMPOS_ARLA);
  const result = await request.query<ContextoArla>(`
    SELECT
      a.data                  AS data,
      LEFT(RTRIM(a.hora), 5)  AS hora,
      a.codposto              AS codposto,
      a.litros                AS litros,
      a.odometro              AS odometro,
      a.valorAbastec          AS valor,
      (SELECT MAX(TRY_CAST(RTRIM(x.numdespp) AS INT))
        FROM FROTA.dbo.desppos x
        WHERE x.placa = @placa AND x.numviag = @numviag AND x.citempos = @arla) AS maxNumero
    FROM FROTA.dbo.AbaPosto a
    WHERE a.placa = @placa AND a.id_abaposto = @aba
  `);
  return result.recordset[0] ?? null;
};

/**
 * Monta a linha que a tela gravaria. Regras das capturas de 26/11:
 * - `numdespp` = maior ARLA da viagem + 1, começando em 51;
 * - `vldespp` = `AbaPosto.valorAbastec` cheio (os jobs de preço recalculam
 *   depois: no histórico só ~30% continuam iguais);
 * - odômetro em `velopos`; `kmpos`, `dataviag`, `TBVGA_ID` e
 *   `vldesppsemicms` vazios.
 */
const montarPlanoArla = (
  v: VinculoArla,
  c: ContextoArla,
): { plano: PlanoArla } | { erro: string } => {
  if (c.odometro === null) return { erro: 'abastecimento sem odômetro' };
  if (!c.valor) return { erro: 'abastecimento sem valor' };

  const numero = Math.max(NUMDESPP_ARLA_INICIAL, (c.maxNumero ?? 0) + 1);
  if (numero > 99) return { erro: 'viagem sem número de ARLA livre' };

  return {
    plano: {
      idAbaposto: v.arla.idAbaposto,
      viagemId: v.arla.viagemId,
      desppos: {
        placa: v.arla.placa,
        numviag: v.arla.numviag,
        numdespp: String(numero),
        codposto: c.codposto,
        citempos: CITEMPOS_ARLA,
        dtdespp: c.data,
        vldespp: c.valor,
        pagapos: false,
        quantpos: c.litros,
        velopos: c.odometro,
        confere: false,
        virada: false,
        horadespp: c.hora,
        id_abaposto: v.arla.idAbaposto,
        diftelemetria: false,
        percentualArlaDiesel: v.percentual,
      },
    },
  };
};

/**
 * Grava o ARLA numa transação: relê com trava se a liberação continua de pé,
 * se a viagem continua existindo, se o abastecimento não mudou e continua sem
 * despesa e se o número está livre (o operador pode ter lançado no meio).
 * Qualquer divergência desfaz tudo. O plano gravado fica em
 * `arla_liberado.plano`, para conferir e desfazer.
 */
export const gravarArla = async (plano: PlanoArla): Promise<void> => {
  const fnName = 'gravarArla';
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
    const p = plano.desppos;
    const request = new mssql.Request(transaction);
    request.input('aba', mssql.Int, plano.idAbaposto);
    request.input('viagem', mssql.Int, plano.viagemId);
    request.input('placa', mssql.VarChar(8), p.placa);
    request.input('numviag', mssql.VarChar(6), p.numviag);
    request.input('numdespp', mssql.VarChar(2), p.numdespp);
    request.input('codposto', mssql.VarChar(3), p.codposto);
    request.input('citempos', mssql.VarChar(2), p.citempos);
    request.input('data', mssql.DateTime, p.dtdespp);
    request.input('valor', mssql.Float, p.vldespp);
    request.input('litros', mssql.Float, p.quantpos);
    request.input('odometro', mssql.Int, p.velopos);
    request.input('hora', mssql.VarChar(5), p.horadespp);
    request.input('perc', mssql.Float, p.percentualArlaDiesel);
    request.input('plano', mssql.NVarChar(mssql.MAX), JSON.stringify(plano));

    // 1. confere com trava, numa consulta separada da escrita: RAISERROR não
    // interrompe o lote, mas rejeita a consulta e o catch desfaz tudo. As
    // buscas no desppos/abastec vão pela placa (sem índice em id_abaposto)
    await request.query(`
      SET XACT_ABORT ON;
      IF NOT EXISTS (
        SELECT 1 FROM INTEGRATION.${DB_SCHEMA}.arla_liberado WITH (UPDLOCK, HOLDLOCK)
        WHERE id_abaposto = @aba AND status = 'liberado'
      )
        RAISERROR('autorização cancelada', 16, 1);
      IF NOT EXISTS (
        SELECT 1 FROM FROTA.dbo.viagem WITH (UPDLOCK, HOLDLOCK)
        WHERE viagemId = @viagem AND placa = @placa AND numviag = @numviag
      )
        RAISERROR('viagem não encontrada', 16, 1);
      IF NOT EXISTS (
        SELECT 1 FROM FROTA.dbo.AbaPosto WITH (UPDLOCK, HOLDLOCK)
        WHERE placa = @placa AND id_abaposto = @aba AND citempos = @citempos
          AND codposto = @codposto AND ABS(litros - @litros) < 0.01
          AND odometro = @odometro AND ABS(valorAbastec - @valor) < 0.01
      )
        RAISERROR('o abastecimento mudou (placa, posto, combustível, litros, odômetro ou valor)', 16, 1);
      IF EXISTS (SELECT 1 FROM FROTA.dbo.desppos WITH (UPDLOCK, HOLDLOCK) WHERE placa = @placa AND id_abaposto = @aba)
        OR EXISTS (SELECT 1 FROM FROTA.dbo.abastec WITH (UPDLOCK, HOLDLOCK) WHERE placa = @placa AND id_abaposto = @aba)
        RAISERROR('abastecimento já lançado', 16, 1);
      IF EXISTS (SELECT 1 FROM FROTA.dbo.desppos WITH (UPDLOCK, HOLDLOCK) WHERE placa = @placa AND numviag = @numviag AND numdespp = @numdespp)
        RAISERROR('número da despesa já usado na viagem', 16, 1);
    `);

    // 2. a despesa, como a tela grava
    await request.query(`
      INSERT INTO FROTA.dbo.desppos (
        placa, numviag, numdespp, codposto, citempos, dtdespp, vldespp, pagapos, quantpos,
        velopos, confere, virada, horadespp, id_abaposto, diftelemetria, percentualArlaDiesel
      ) VALUES (
        @placa, @numviag, @numdespp, @codposto, @citempos, @data, @valor, 0, @litros,
        @odometro, 0, 0, @hora, @aba, 0, @perc
      );

      UPDATE INTEGRATION.${DB_SCHEMA}.arla_liberado
      SET status = 'gravado', erro = NULL, processado_em = GETDATE(), plano = @plano
      WHERE id_abaposto = @aba;
    `);

    await transaction.commit();
  } catch (error) {
    // num deadlock o servidor já desfez; o rollback falharia e esconderia a causa
    await transaction.rollback().catch(() => undefined);
    throw new FluxuError({
      status: 500,
      message: `(${fnName}) Could not write the ARLA ${plano.idAbaposto}.`,
      error,
    });
  }
};

// ----------------------------------------------------------------------

const getLiberados = async (): Promise<Liberacao[]> => {
  try {
    const request = await getSqlServerRequest(QUERY_TIMEOUT_MS);
    const result = await request.query<Liberacao>(`
      SELECT id_abaposto AS idAbaposto, origem
      FROM INTEGRATION.${DB_SCHEMA}.arla_liberado
      WHERE status = 'liberado'
      ORDER BY liberado_em
    `);
    return result.recordset;
  } catch (error) {
    throw new FluxuError({
      status: 500,
      message: '(getLiberados) Could not read the released ARLA.',
      error,
    });
  }
};

/** Fecha uma liberação sem gravar; só se ela continuar 'liberado'. */
const marcarLiberacao = async (
  idAbaposto: number,
  status: Resultado,
  erro: string,
): Promise<void> => {
  const request = await getSqlServerRequest(QUERY_TIMEOUT_MS);
  request.input('aba', mssql.Int, idAbaposto);
  request.input('status', mssql.VarChar(12), status);
  request.input('erro', mssql.NVarChar(mssql.MAX), erro);
  await request.query(`
    UPDATE INTEGRATION.${DB_SCHEMA}.arla_liberado
    SET status = @status, erro = @erro, processado_em = GETDATE()
    WHERE id_abaposto = @aba AND status = 'liberado'
  `);
};

/** A mensagem do banco (RAISERROR) por baixo do FluxuError, para o painel. */
const mensagemDoErro = (error: unknown): string => {
  const causa = error instanceof FluxuError ? error.error : error;
  if (causa instanceof Error) return causa.message;
  return error instanceof Error ? error.message : String(error);
};

/** Por que a decisão desta execução não deixa gravar o que foi liberado. */
const motivoRecusa = (
  liberacao: Liberacao,
  vinculo: VinculoArla | undefined,
): string | null => {
  if (!vinculo) {
    return 'O ARLA não está mais sem despesa (lançado) ou a placa não tem mais viagem aberta.';
  }
  if (vinculo.decisao === 'vincular') return null;
  const mudou = `A decisão do bot mudou para "${vinculo.decisao}"${vinculo.motivo ? ` (${vinculo.motivo})` : ''}.`;
  if (liberacao.origem !== 'excecao') return mudou;
  if (
    vinculo.decisao === 'excecao' &&
    vinculo.motivo &&
    MOTIVOS_ARLA_LIBERAVEIS.includes(vinculo.motivo)
  ) {
    return null;
  }
  return `${mudou} Essa exceção precisa ser ajustada no sistema de viagens.`;
};

/**
 * No modo automático, libera em nome do bot os ARLA com decisão "vincular".
 * Uma liberação automática recusada volta a valer se a decisão voltou a ser
 * vincular; as com erro ou feitas por alguém ficam como estão.
 */
export const liberarArlasAutomaticos = async (
  vinculos: VinculoArla[],
): Promise<number> => {
  if (ENV.BOT_DRY_RUN) return 0;

  const liberar = vinculos.filter((v) => v.decisao === 'vincular');
  if (liberar.length === 0) return 0;

  try {
    let total = 0;
    // 1 parameter per row, far below the 2100 limit of a request
    for (let i = 0; i < liberar.length; i += 1000) {
      const lote = liberar.slice(i, i + 1000);
      const request = await getSqlServerRequest(QUERY_TIMEOUT_MS);
      request.input('nome', mssql.NVarChar(200), NOME_AUTOMATICO);
      const values = lote
        .map((v, j) => {
          request.input(`aba${j}`, mssql.Int, v.arla.idAbaposto);
          return `(@aba${j})`;
        })
        .join(', ');
      const result = await request.query(`
        MERGE INTEGRATION.${DB_SCHEMA}.arla_liberado WITH (HOLDLOCK) AS target
        USING (VALUES ${values}) AS src (id_abaposto)
        ON target.id_abaposto = src.id_abaposto
        WHEN MATCHED AND target.origem = 'automatico' AND target.status = 'recusado' THEN UPDATE SET
          status = 'liberado',
          erro = NULL,
          processado_em = NULL,
          liberado_em = GETDATE()
        WHEN NOT MATCHED THEN INSERT (id_abaposto, user_name, origem)
          VALUES (src.id_abaposto, @nome, 'automatico');
      `);
      total += result.rowsAffected[0] ?? 0;
    }
    return total;
  } catch (error) {
    throw new FluxuError({
      status: 500,
      message: '(liberarArlasAutomaticos) Could not release the ARLA.',
      error,
    });
  }
};

/**
 * Grava os ARLA liberados que a decisão desta execução ainda deixa gravar.
 * Um por viagem a cada execução: o número do próximo depende do anterior.
 */
export const processarArlasLiberados = async (
  vinculos: VinculoArla[],
): Promise<{ gravados: number; recusados: number; erros: number }> => {
  const fnName = 'processarArlasLiberados';
  const contagem = { gravados: 0, recusados: 0, erros: 0 };

  const liberados = await getLiberados();
  if (liberados.length === 0) return contagem;

  if (ENV.BOT_DRY_RUN) {
    console.info(
      `[Fluxu] (${fnName}) ${liberados.length} ARLA liberados aguardando: BOT_DRY_RUN ligado, nada é gravado no legado.`,
    );
    return contagem;
  }

  const porAbastecimento = new Map(vinculos.map((v) => [v.arla.idAbaposto, v]));
  const viagensGravadas = new Set<number>();

  for (const liberacao of liberados) {
    const { idAbaposto } = liberacao;
    const vinculo = porAbastecimento.get(idAbaposto);
    if (vinculo && viagensGravadas.has(vinculo.arla.viagemId)) continue;

    try {
      const recusa = motivoRecusa(liberacao, vinculo);
      if (recusa || !vinculo) {
        await marcarLiberacao(idAbaposto, 'recusado', recusa ?? '');
        contagem.recusados++;
        continue;
      }

      const contexto = await getContextoArla(vinculo);
      const resultado = contexto
        ? montarPlanoArla(vinculo, contexto)
        : { erro: 'abastecimento não encontrado' };
      if ('erro' in resultado) {
        await marcarLiberacao(
          idAbaposto,
          'erro',
          `Não foi possível montar o lançamento: ${resultado.erro}.`,
        );
        contagem.erros++;
        continue;
      }

      await gravarArla(resultado.plano);
      viagensGravadas.add(vinculo.arla.viagemId);
      contagem.gravados++;
      console.info(
        `[Fluxu] (${fnName}) Gravado o ARLA ${idAbaposto} na viagem ${vinculo.arla.placa}/${vinculo.arla.numviag} (despesa ${resultado.plano.desppos.numdespp}, ${liberacao.origem})`,
      );
    } catch (error) {
      console.error(`[Fluxu] (${fnName}) ARLA ${idAbaposto}: `, error);
      contagem.erros++;
      // a gravação foi desfeita; se nem o erro der para registrar, fica
      // 'liberado' e a próxima execução tenta de novo
      await marcarLiberacao(idAbaposto, 'erro', mensagemDoErro(error)).catch(
        (e) => console.error(`[Fluxu] (${fnName}) `, e),
      );
    }
  }

  return contagem;
};
