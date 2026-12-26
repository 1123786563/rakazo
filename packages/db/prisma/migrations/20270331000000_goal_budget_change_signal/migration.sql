-- The overview also reads the active totals and the count of unresolved calls.
-- Reuse the transaction-scoped, member-only notification for both changes.
CREATE TRIGGER goal_budget_change AFTER INSERT OR UPDATE OF "startsAt", "endsAt", currency, "capMicros", "heldMicros", "spentMicros" OR DELETE
  ON goal_budget_windows FOR EACH ROW EXECUTE FUNCTION notify_goal_member();
CREATE TRIGGER goal_unknown_call_change AFTER INSERT OR UPDATE OF state OR DELETE
  ON goal_reservations FOR EACH ROW EXECUTE FUNCTION notify_goal_member();
