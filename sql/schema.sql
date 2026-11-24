USE [INTEGRATION];
GO

CREATE SCHEMA trip_fuel;
GO

CREATE TABLE INTEGRATION.trip_fuel.sync_job (
  id          INT IDENTITY(1,1) PRIMARY KEY,
  type        NVARCHAR(64)  NOT NULL,
  error       NVARCHAR(MAX) NULL,
  started_at  DATETIME      NOT NULL,
  ended_at    DATETIME      NOT NULL,
  duration_ms FLOAT         NOT NULL
);
GO

CREATE TABLE INTEGRATION.trip_fuel.vinculo (
  viagem_abastecimento_id INT           NOT NULL PRIMARY KEY,
  viagem_id               INT           NOT NULL,
  placa                   VARCHAR(8)    NOT NULL,
  numviag                 CHAR(6)       NOT NULL,
  sequencia               INT           NULL,
  -- forecast
  posto_id                INT           NULL,
  nome_posto              VARCHAR(100)  NULL,
  litros_previsto         FLOAT         NULL,
  odometro_previsto       INT           NULL,
  odometro_ajustado       INT           NULL,
  id_abaposto             INT           NULL,
  data_abastecimento      DATETIME      NULL,
  posto_id_realizado      INT           NULL,
  litros_realizado        FLOAT         NULL,
  odometro_realizado      INT           NULL,
  dif_km                  INT           NULL, 
  dif_litros              FLOAT         NULL, 
  candidatos              INT           NOT NULL,
  viagens_abertas         INT           NOT NULL,
  decisao                 VARCHAR(12)   NOT NULL,
  motivo                  VARCHAR(30)   NULL,
  dry_run                 BIT           NOT NULL,
  created_at              DATETIME      NOT NULL DEFAULT GETDATE(),
  verificado_em           DATETIME      NOT NULL DEFAULT GETDATE()
);
