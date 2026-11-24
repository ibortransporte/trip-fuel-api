USE [INTEGRATION];
GO

CREATE OR ALTER VIEW [trip_fuel].[view_vinculos] AS
SELECT
    v.*,
    va.AbastecStatusDescricao AS [status_legado],
    d.[AbastecId]             AS [id_abaposto_legado],
    CASE
        WHEN va.AbastecStatusCodigo = 0                                  THEN 'pendente'
        WHEN v.[decisao] = 'vincular' AND d.[AbastecId] = v.[id_abaposto] THEN 'acertou'
        WHEN v.[decisao] = 'vincular'                                    THEN 'errou'
        ELSE 'operador_vinculou'
    END                       AS [comparacao]
FROM [INTEGRATION].[trip_fuel].[vinculo] v
         INNER JOIN [GEOPROCESSAMENTO].[dbo].[ViagemAbastecimentos] va
                    ON va.[ViagemAbastecimentoId] = v.[viagem_abastecimento_id]
         OUTER APPLY (SELECT TOP 1 x.[AbastecId]
                      FROM [GEOPROCESSAMENTO].[dbo].[ViagemAbastecDetalhes] x
                      WHERE x.[ViagemAbastecimentoId] = v.[viagem_abastecimento_id]
                        AND x.[TipoAbastecimento] = 2 -- the fueling; 1 is the telemetry reading
                      ORDER BY x.[ViagemAbastecDetalheId]) d;
