USE [INTEGRATION];
GO

-- The links someone released to the bot in the panel (frota-automacao/panel),
-- like cte_auto.carga_liberada in the CT-e bot. The bot only writes to the
-- legacy system the forecasts listed here with status 'liberado', and only if
-- its decision is still to link the same fueling (id_abaposto): what the
-- person saw is what gets written.
--
-- status:
--   liberado  waiting for the next run (deleting the row cancels it)
--   gravado   written; lancamento_id points to trip_fuel.lancamento
--   recusado  not written: the decision changed, the forecast is no longer
--             pending, or it was recreated by the link of an earlier one (the
--             forecast gets a new id: release it again)
--   erro      the write failed and was rolled back (erro has why)
--   desfeito  written and undone (scripts/desfazer.ts); not written again
--
-- The name of who released it is kept as text, as in carga_liberada: the
-- people are in the postgres of Hasura.

CREATE TABLE INTEGRATION.trip_fuel.vinculo_liberado (
  viagem_abastecimento_id INT           NOT NULL PRIMARY KEY,
  id_abaposto             INT           NOT NULL,
  user_uuid               VARCHAR(36)   NULL,
  user_name               NVARCHAR(200) NULL,
  liberado_em             DATETIME      NOT NULL DEFAULT GETDATE(),
  status                  VARCHAR(12)   NOT NULL DEFAULT 'liberado',
  erro                    NVARCHAR(MAX) NULL,
  processado_em           DATETIME      NULL,
  lancamento_id           INT           NULL,
  CONSTRAINT CK_trip_fuel_vinculo_liberado_status
    CHECK ([status] IN ('liberado', 'gravado', 'recusado', 'erro', 'desfeito'))
);
GO
