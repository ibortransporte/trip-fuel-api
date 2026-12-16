USE [INTEGRATION];
GO

-- ARLA launched on a trip (src/services/arla). No forecast: the screen
-- ("Lançar ARLA Em Viagem") writes a single FROTA.desppos row, so the bot
-- needs no grant beyond the INSERT on desppos it already has
-- (sql/grants_escrita.sql).

-- The decision for each ARLA without expense, one row per fueling, updated on
-- every run while it has no expense (like trip_fuel.vinculo for diesel).
--
-- decisao / motivo:
--   vincular
--   aguardando  diesel_pendente          the diesel of the same stop (same
--                                        odometer) has no expense yet
--   excecao     sem_odometro             fueling without odometer
--               sem_valor                fueling without value
--               litros_acima             above LIMITE_LITROS_ARLA (100 L)
--               varios_arla              another ARLA without expense at the
--                                        same odometer (duplicate sale?)
--               sem_viagem_diesel        the diesel of the same stop has
--                                        an expense, but its trip was not
--                                        found
--               sem_viagem_periodo       no diesel at the same stop and no
--                                        trip started before the fueling
--               odometro_menor           odometer below the last linked
--                                        fueling of the plate
CREATE TABLE INTEGRATION.trip_fuel.vinculo_arla (
  id_abaposto         INT           NOT NULL PRIMARY KEY,
  viagem_id           INT           NOT NULL,
  placa               VARCHAR(8)    NOT NULL,
  numviag             CHAR(6)       NOT NULL,
  data_abastecimento  DATETIME      NOT NULL,
  codposto            VARCHAR(3)    NULL,
  litros              FLOAT         NOT NULL,
  odometro            INT           NULL,
  valor               FLOAT         NULL,
  ultimo_odometro     INT           NULL,
  diesel_mesma_parada INT           NOT NULL,
  diesel_vinculado    INT           NOT NULL,
  percentual          FLOAT         NULL,
  decisao             VARCHAR(12)   NOT NULL,
  motivo              VARCHAR(30)   NULL,
  dry_run             BIT           NOT NULL,
  created_at          DATETIME      NOT NULL DEFAULT GETDATE(),
  verificado_em       DATETIME      NOT NULL DEFAULT GETDATE()
);
GO

-- The ARLA someone released to the bot, like trip_fuel.vinculo_liberado. The
-- bot only writes the ones listed here with status 'liberado', and only if
-- its decision is still 'vincular'.
--
-- status: liberado | gravado | recusado | erro | desfeito (see
-- vinculo_liberado.sql). plano holds the desppos row written (gravado), what
-- is needed to check and undo it.
CREATE TABLE INTEGRATION.trip_fuel.arla_liberado (
  id_abaposto   INT           NOT NULL PRIMARY KEY,
  user_uuid     VARCHAR(36)   NULL,
  user_name     NVARCHAR(200) NULL,
  liberado_em   DATETIME      NOT NULL DEFAULT GETDATE(),
  status        VARCHAR(12)   NOT NULL DEFAULT 'liberado',
  erro          NVARCHAR(MAX) NULL,
  processado_em DATETIME      NULL,
  plano         NVARCHAR(MAX) NULL,
  CONSTRAINT CK_trip_fuel_arla_liberado_status
    CHECK ([status] IN ('liberado', 'gravado', 'recusado', 'erro', 'desfeito'))
);
GO

-- Release one ARLA by hand, until the panel has it:
--   INSERT INTO INTEGRATION.trip_fuel.arla_liberado (id_abaposto, user_name)
--   VALUES (<id_abaposto>, N'<who>');
