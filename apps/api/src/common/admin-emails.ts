/**
 * Single source of truth for "is this user an ops-admin?" — env ADMIN_EMAILS
 * whitelist. Shared by AdminGuard (route protection) and /auth/me (so the
 * frontend can hide admin-only nav / skip admin-only API calls instead of
 * blindly hitting them and getting a 403 + console error on every page).
 */
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS ?? '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

export function isAdminEmail(email?: string | null): boolean {
  if (!email || ADMIN_EMAILS.length === 0) return false;
  return ADMIN_EMAILS.includes(email.trim().toLowerCase());
}
