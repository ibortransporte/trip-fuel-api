-- Write permissions the bot needs in the legacy system to link a fueling the
-- way the screen does (src/services/vinculo/gravacao.ts). Applied by the DBA,
-- only when the pilot is approved. Everything else in FROTA /
-- GEOPROCESSAMENTO stays read-only.
--
-- No DELETE on abastec, desppos and ViagemAbastecDetalhes: only the undo
-- (src/services/vinculo/desfazer.ts) needs it, and the Protheus does not undo
-- the expense anyway. If an undo is ever needed, the DBA grants it for the
-- occasion (see the end of this file), or deletes by hand what
-- `npm run desfazer -- <id>` lists without --confirmar.
--
-- The login is integration_user, the one the bot already uses (shared with
-- the other bots of infra-integration, which do not touch these tables). A
-- login of the bot's own is in sql/login_bot.sql, if it is created later:
-- then replace integration_user below with trip_fuel_bot.
--
-- No active trigger on these tables (desppos.tri_postosibor_conf is
-- disabled; checked 23/11/2026).

USE [FROTA];
GO
-- the fueling and the expense of the trip
GRANT INSERT ON dbo.abastec TO [integration_user];
GRANT INSERT ON dbo.desppos TO [integration_user];
GO

USE [GEOPROCESSAMENTO];
GO
-- the forecast: status on link and undo, and the odometer of the next
-- forecasts of the trip shifted in place (same id; no INSERT or DELETE)
GRANT UPDATE ON dbo.ViagemAbastecimentos TO [integration_user];
-- the fueling row of the forecast
GRANT INSERT ON dbo.ViagemAbastecDetalhes TO [integration_user];
GO

-- To take it back (stops any write to the legacy at once):
--   USE [FROTA];
--   REVOKE INSERT ON dbo.abastec FROM [integration_user];
--   REVOKE INSERT ON dbo.desppos FROM [integration_user];
--   USE [GEOPROCESSAMENTO];
--   REVOKE UPDATE ON dbo.ViagemAbastecimentos FROM [integration_user];
--   REVOKE INSERT ON dbo.ViagemAbastecDetalhes FROM [integration_user];
--
-- Only for an undo, when needed (take it back afterwards):
--   USE [FROTA];
--   GRANT DELETE ON dbo.abastec TO [integration_user];
--   GRANT DELETE ON dbo.desppos TO [integration_user];
--   USE [GEOPROCESSAMENTO];
--   GRANT DELETE ON dbo.ViagemAbastecDetalhes TO [integration_user];
