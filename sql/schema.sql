-- Schema of the bot inside the INTEGRATION database.
-- The bot reads and writes the legacy fleet data in FROTA; this schema only
-- keeps its own control tables.

CREATE SCHEMA trip_fuel;
GO

-- one row per execution of a loop executor (written by saveSyncJobs)
CREATE TABLE INTEGRATION.trip_fuel.sync_job (
  id          INT IDENTITY(1,1) PRIMARY KEY,
  type        NVARCHAR(64)  NOT NULL,
  error       NVARCHAR(MAX) NULL,
  started_at  DATETIME      NOT NULL,
  ended_at    DATETIME      NOT NULL,
  duration_ms FLOAT         NOT NULL
);
