USE [INTEGRATION];
GO

CREATE OR ALTER VIEW [trip_fuel].[view_excecoes] AS
SELECT
    v.[placa],
    v.[numviag],
    v.[nome_posto],
    v.[litros_previsto],
    v.[odometro_ajustado],
    v.[id_abaposto],
    v.[data_abastecimento],
    v.[litros_realizado],
    v.[odometro_realizado],
    v.[dif_litros],
    v.[dif_km],
    v.[motivo],
    CASE v.[motivo]
        WHEN 'litros_acima'          THEN 'Diferença de litros acima da tolerância: precisa de justificativa'
        WHEN 'acima_tanque'          THEN 'Litros acima da capacidade do tanque do veículo'
        WHEN 'odometro_fora'         THEN 'Abastecimento no posto previsto, mas odômetro fora da tolerância'
        WHEN 'posto_diferente'       THEN 'Abastecimento com odômetro compatível em outro posto'
        WHEN 'varios_candidatos'     THEN 'Mais de um abastecimento compatível (venda duplicada?)'
        WHEN 'sem_odometro_previsto' THEN 'Previsto sem odômetro'
    END AS [descricao],
    v.[viagens_abertas],
    v.[verificado_em]
FROM [INTEGRATION].[trip_fuel].[vinculo] v
         INNER JOIN [GEOPROCESSAMENTO].[dbo].[ViagemAbastecimentos] va
                    ON va.[ViagemAbastecimentoId] = v.[viagem_abastecimento_id]
WHERE v.[decisao] = 'excecao'
  AND va.[AbastecStatusCodigo] = 0;
