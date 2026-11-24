USE [INTEGRATION];
GO

-- Turns the bot back on: it works again on the next run (up to 15 min).

UPDATE INTEGRATION.trip_fuel.bot_controle
SET ativo = 1, alterado_em = GETDATE()
WHERE job = 'vinculo-abastecimento';

SELECT job, ativo, alterado_em FROM INTEGRATION.trip_fuel.bot_controle;
