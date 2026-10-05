-- Row-level delete/update guards do not fire for TRUNCATE. Keep the singleton
-- and append-only command ledger protected from ordinary SQL truncation too.
CREATE TRIGGER platform_emergency_stop_no_truncate
  BEFORE TRUNCATE ON platform_emergency_stop
  FOR EACH STATEMENT EXECUTE FUNCTION platform_emergency_stop_no_delete();

CREATE TRIGGER platform_emergency_stop_commands_no_truncate
  BEFORE TRUNCATE ON platform_emergency_stop_commands
  FOR EACH STATEMENT EXECUTE FUNCTION platform_emergency_stop_commands_immutable();
