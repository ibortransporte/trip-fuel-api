USE [INTEGRATION];
GO

CREATE TABLE INTEGRATION.trip_fuel.bot_controle (
  job         VARCHAR(64) NOT NULL PRIMARY KEY,
  ativo       BIT         NOT NULL DEFAULT 1,
  alterado_em DATETIME    NOT NULL DEFAULT GETDATE()
);
GO

INSERT INTO INTEGRATION.trip_fuel.bot_controle (job)
VALUES ('vinculo-abastecimento');
GO
