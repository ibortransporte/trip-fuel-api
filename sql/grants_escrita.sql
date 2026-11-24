-- Write permissions the bot needs in the legacy system to link a fueling the
-- way the screen does (src/services/vinculo/gravacao.ts) and to undo it
-- (src/services/vinculo/desfazer.ts). Applied by the DBA, only when the pilot
-- is approved. Everything else in FROTA / GEOPROCESSAMENTO stays read-only.
--
-- <login>: the bot's login. Today it is the shared integration_user; a login
-- of its own (e.g. trip_fuel_bot) makes its writes traceable and lets the
-- permissions be taken away without touching the other bots. With a new
-- login, also grant it what integration_user already has (SELECT on the
-- legacy, SELECT/INSERT/UPDATE/DELETE on SCHEMA::trip_fuel in INTEGRATION)
-- and change MSSQL_USER/MSSQL_PASSWORD of the frota-automacao-api service.
--
-- No active trigger on these tables (desppos.tri_postosibor_conf is
-- disabled; checked 23/11/2026).

USE [FROTA];
GO
-- the fueling and the expense of the trip: insert on link, delete on undo
GRANT INSERT, DELETE ON dbo.abastec TO [<login>];
GRANT INSERT, DELETE ON dbo.desppos TO [<login>];
GO

USE [GEOPROCESSAMENTO];
GO
-- the forecast: status on link and undo; the next forecasts of the trip are
-- deleted and inserted again with the odometer shifted, as the screen does
GRANT INSERT, UPDATE, DELETE ON dbo.ViagemAbastecimentos TO [<login>];
-- the fueling row of the forecast: insert on link, delete on undo
GRANT INSERT, DELETE ON dbo.ViagemAbastecDetalhes TO [<login>];
GO

-- To take it back (stops any write to the legacy at once):
--   USE [FROTA];
--   REVOKE INSERT, DELETE ON dbo.abastec FROM [<login>];
--   REVOKE INSERT, DELETE ON dbo.desppos FROM [<login>];
--   USE [GEOPROCESSAMENTO];
--   REVOKE INSERT, UPDATE, DELETE ON dbo.ViagemAbastecimentos FROM [<login>];
--   REVOKE INSERT, DELETE ON dbo.ViagemAbastecDetalhes FROM [<login>];
