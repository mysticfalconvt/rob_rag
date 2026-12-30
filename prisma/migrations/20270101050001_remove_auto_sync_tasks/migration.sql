-- The legacy "auto_sync" scheduled task type did nothing useful (Paperless was
-- skipped, Google Calendar and Goodreads threw "not yet implemented"); the
-- daily sync (lib/syncAll.ts) replaced it and the runner no longer knows the
-- type. Delete these tasks so they stop failing; their executions cascade.
DELETE FROM "ScheduledTask" WHERE "type" = 'auto_sync';
