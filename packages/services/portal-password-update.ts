import type { Session, SupabaseClient, User } from '@supabase/supabase-js';
import type { PortalConfig } from './auth-schemas';

type Decision =
  | { kind: 'denied' | 'outcome-unknown' }
  | { kind: 'updated'; revocation: 'confirmed' | 'unconfirmed' };

type Portal = Pick<PortalConfig, 'role'>;

function compatible(user: User | null | undefined, original: User, portal: Portal): boolean {
  const meta = user?.app_metadata;
  const expected = original.app_metadata;
  return !!user && user.id === original.id &&
    user.is_anonymous === false &&
    meta?.role === portal.role && expected?.role === portal.role &&
    (meta.entityId ?? null) === (expected.entityId ?? null) &&
    meta.tad_driver_registration === undefined &&
    expected.tad_driver_registration === undefined &&
    meta.tad_driver_activation === expected.tad_driver_activation &&
    meta.tad_onboarding_reservation === expected.tad_onboarding_reservation;
}

function usable(session: Session | null | undefined): session is Session {
  return !!session && !!session.user &&
    typeof session.access_token === 'string' && session.access_token.length > 0 &&
    session.access_token.length <= 8192 &&
    typeof session.refresh_token === 'string' && session.refresh_token.length > 0 &&
    session.refresh_token.length <= 8192 &&
    typeof session.expires_at === 'number' &&
    Number.isFinite(session.expires_at) &&
    session.expires_at > Date.now() / 1000 + 60;
}

/**
 * Existing signed-in password change containment, NOT proof of recovery-link
 * purpose or durable business ownership. The provider enforces its own policy.
 * The isolated client must not persist, auto-refresh or detect URL sessions.
 * No retry after dispatch; a failed response may conceal a committed update.
 */
export async function updateVerifiedPortalPassword(
  shared: Pick<SupabaseClient, 'auth'>,
  createIsolated: () => Pick<SupabaseClient, 'auth'>,
  portal: Portal,
  password: string,
): Promise<Decision> {
  let dispatched = false;
  try {
    const initial = await shared.auth.getSession();
    const session = initial.data?.session;
    if (initial.error || !usable(session) || !compatible(session.user, session.user, portal)) {
      return { kind: 'denied' };
    }
    // Copy the exact credentials; never read a later shared session for writing.
    const { access_token, refresh_token } = session;
    const original = { ...session.user, app_metadata: { ...session.user.app_metadata } };
    const verified = await shared.auth.getUser(access_token);
    if (verified.error || !compatible(verified.data?.user, original, portal)) {
      return { kind: 'denied' };
    }

    const isolated = createIsolated();
    const installed = await isolated.auth.setSession({ access_token, refresh_token });
    const bound = installed.data?.session;
    if (installed.error || !usable(bound) ||
      bound.access_token !== access_token || bound.refresh_token !== refresh_token ||
      !compatible(bound.user, original, portal) ||
      !compatible(installed.data?.user, original, portal)) {
      return { kind: 'denied' };
    }
    const fresh = await isolated.auth.getUser(access_token);
    if (fresh.error || !compatible(fresh.data?.user, original, portal) || !usable(bound)) {
      return { kind: 'denied' };
    }
    dispatched = true;
    const updated = await isolated.auth.updateUser({ password });
    if (updated.error || !compatible(updated.data?.user, original, portal)) {
      return { kind: 'outcome-unknown' };
    }
    try {
      const signedOut = await isolated.auth.signOut({ scope: 'global' });
      return { kind: 'updated', revocation: signedOut.error ? 'unconfirmed' : 'confirmed' };
    } catch {
      return { kind: 'updated', revocation: 'unconfirmed' };
    }
  } catch {
    return { kind: dispatched ? 'outcome-unknown' : 'denied' };
  }
}
