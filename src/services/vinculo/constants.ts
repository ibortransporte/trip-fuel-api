// ----------------------------------------------------------------------
// Parâmetros do vínculo automático. Ficam fixos no código de propósito:
// mudam junto com um deploy. Os dois primeiros vieram do Carlos (reunião de
// 19/11/2026); o valor final é decisão do PO.
// ----------------------------------------------------------------------

/** Diferença máxima de odômetro (km), para mais ou para menos. */
export const TOLERANCIA_KM = 40;

/**
 * Diferença de litros a partir da qual a operação exige justificativa. A tela
 * não bloqueia; o bot não justifica, então acima disso vira exceção.
 *
 * A tela compara a diferença arredondada: com |dif| >= 29,5 L grava
 * `PendenciaConfirmada = 0` (justificativa pendente). Verificado em 60 dias de
 * vínculos (23/11/2026): de 29,0 a 29,5 L, 50 com 1 e 2 com 0; de 29,5 a
 * 30 L, 3 com 1 e 42 com 0.
 */
export const TOLERANCIA_LITROS = 30;

/** Abastecimentos são buscados a partir desse tanto antes do início da viagem. */
export const DIAS_ANTES_INICIO = 2;

/**
 * Teto da busca. Há viagens abertas há anos no legado; sem o teto elas puxam
 * todo o histórico do AbaPosto da placa.
 */
export const JANELA_MAX_DIAS = 30;

/** `AbaPosto.citempos` do diesel. ARLA (22) tem fluxo próprio na tela. */
export const CITEMPOS_DIESEL = '21';

/** `AbaPosto.citempos` do ARLA ("Lançar ARLA Em Viagem"; ver services/arla). */
export const CITEMPOS_ARLA = '22';

/**
 * Primeiro `desppos.numdespp` de ARLA na viagem; os seguintes são 52, 53...
 * A numeração conta só os ARLA do `desppos`, não o `abastec.numaba` (há
 * viagens com abastec 52 e ARLA 51 e 52; histórico de out-nov/2026).
 */
export const NUMDESPP_ARLA_INICIAL = 51;

/**
 * ARLA acima disto vai para o operador conferir (decisão de 16/12/2026). No
 * histórico desde 01/06/2026, 95% tem até 64 L e 2,1% passa de 100 L (vários
 * de ~520-550 L, que não cabem num tanque de ARLA). O cadastro (`auto`) não
 * guarda a capacidade do tanque de ARLA.
 */
export const LIMITE_LITROS_ARLA = 100;

/**
 * `ViagemAbastecDetalhes.PendenciaConfirmada` da linha do abastecimento: 1
 * quando a diferença de litros está dentro da tolerância (ver
 * TOLERANCIA_LITROS), 0 quando a tela pede justificativa. O bot só vincula
 * dentro da tolerância, então grava sempre 1.
 */
export const PENDENCIA_CONFIRMADA = true;

/** As leituras cruzam FROTA e GEOPROCESSAMENTO; o padrão do pool (30s) não cobre. */
export const QUERY_TIMEOUT_MS = 5 * 60_000;
