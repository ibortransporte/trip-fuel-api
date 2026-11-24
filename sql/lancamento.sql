USE [INTEGRATION];
GO

-- One row per link the bot writes to the legacy (gravarVinculo): the plan it
-- wrote, the id of the detail row it inserted and the forecasts it recreated
-- (old id -> new id). What is needed to check a link and to undo it
-- (scripts/desfazer.ts).
--
-- status: gravado | desfeito

CREATE TABLE INTEGRATION.trip_fuel.lancamento (
  id                      INT IDENTITY(1,1) PRIMARY KEY,
  viagem_abastecimento_id INT           NOT NULL,
  id_abaposto             INT           NOT NULL,
  plano                   NVARCHAR(MAX) NOT NULL,
  detalhe_id              INT           NULL,
  previstos_recriados     NVARCHAR(MAX) NULL,
  status                  VARCHAR(12)   NOT NULL DEFAULT 'gravado',
  created_at              DATETIME      NOT NULL DEFAULT GETDATE(),
  desfeito_em             DATETIME      NULL
);
GO
