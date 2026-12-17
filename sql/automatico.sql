USE [INTEGRATION];
GO

-- Automatic mode (16/12/2026): the bot writes its "vincular" decisions on its
-- own, and the panel only releases exceptions. Apply BEFORE deploying the bot
-- that reads these columns.

-- 1. The switch of the automatic mode, per job. 0 = the bot only writes what
-- someone released in the panel (as before). Turn on with:
--   UPDATE INTEGRATION.trip_fuel.bot_controle
--   SET automatico = 1, alterado_em = GETDATE() WHERE job = 'vinculo-abastecimento';
ALTER TABLE INTEGRATION.trip_fuel.bot_controle
  ADD automatico BIT NOT NULL CONSTRAINT DF_trip_fuel_bot_controle_automatico DEFAULT 0;
GO

IF NOT EXISTS (SELECT 1 FROM INTEGRATION.trip_fuel.bot_controle WHERE job = 'vinculo-arla')
  INSERT INTO INTEGRATION.trip_fuel.bot_controle (job) VALUES ('vinculo-arla');
GO

-- 2. Who released each one:
--   manual      someone released a "vincular" decision in the panel (before
--               the automatic mode, or "Liberar de novo")
--   automatico  the bot released its own "vincular" decision
--   excecao     someone released an exception in the panel ("Liberar mesmo
--               assim"): the bot writes it while the exception is still one
--               it can write (see src/services/vinculo/liberacao.ts)
-- justificativa: typed in the panel when the difference of liters needs one;
-- the bot writes it to ViagemAbastecimentos.Justificativa, like the screen.
ALTER TABLE INTEGRATION.trip_fuel.vinculo_liberado
  ADD origem VARCHAR(12) NOT NULL CONSTRAINT DF_trip_fuel_vinculo_liberado_origem DEFAULT 'manual',
      justificativa NVARCHAR(4000) NULL;
GO
ALTER TABLE INTEGRATION.trip_fuel.vinculo_liberado
  ADD CONSTRAINT CK_trip_fuel_vinculo_liberado_origem
    CHECK ([origem] IN ('manual', 'automatico', 'excecao'));
GO

ALTER TABLE INTEGRATION.trip_fuel.arla_liberado
  ADD origem VARCHAR(12) NOT NULL CONSTRAINT DF_trip_fuel_arla_liberado_origem DEFAULT 'manual';
GO
ALTER TABLE INTEGRATION.trip_fuel.arla_liberado
  ADD CONSTRAINT CK_trip_fuel_arla_liberado_origem
    CHECK ([origem] IN ('manual', 'automatico', 'excecao'));
GO

-- 3. The fuelings the panel offers when there is more than one candidate
-- (motivo varios_candidatos): JSON [{id, data, litros, odometro, difKm,
-- difLitros}], null for the other decisions.
ALTER TABLE INTEGRATION.trip_fuel.vinculo
  ADD opcoes NVARCHAR(MAX) NULL;
GO

-- view_vinculos selects v.*: recreate it so it has the new column
EXEC sp_refreshview 'trip_fuel.view_vinculos';
GO
