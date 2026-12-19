-- Operational read index only. Apply ONLY through guarded schema maintenance
-- with the documented stopped-writer, recovery and ownership checks.
-- No automatic application startup migration; no row or policy changes.
CREATE INDEX IF NOT EXISTS experimental_forecast_target_first
ON experimental_forecasts(event_id,player_id,prop,at,id);
