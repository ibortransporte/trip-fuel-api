USE [INTEGRATION];
GO

-- Turns the bot off: from the next run on it reads, decides and writes
-- nothing. A run already under way finishes. To turn it back on, run
-- bot_ligar.sql.

UPDATE INTEGRATION.trip_fuel.bot_controle
SET ativo = 0, alterado_em = GETDATE()
WHERE job = 'vinculo-abastecimento';

SELECT job, ativo, alterado_em FROM INTEGRATION.trip_fuel.bot_controle;
