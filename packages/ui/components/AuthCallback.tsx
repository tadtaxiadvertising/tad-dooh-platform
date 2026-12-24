'use client';
import { hasCookieConsent, trackAnalyticsEvent } from '@tad/services/cookie-consent';
import { writeAccessTokenCookie, clearAuthCookies } from '@tad/services/session-cookies';
import { useEffect, useRef } from 'react';
import { useRouter } from 'next/router';
import { ShieldCheck, Loader2, AlertTriangle } from 'lucide-react';
import { PortalConfig, getPortalConfig, supabase, writeSsrSessionCookie } from '@tad/services';

interface AuthCallbackProps {
  config?: PortalConfig;
}

type CallbackStatus = 'pending' | 'exchanging' | 'success' | 'error';

/**
 * AuthCallback — Handles post-authentication redirects.
 *
 * Three flows converge here:
 *   1. Existing password recovery callback — verify the session and navigate
 *      only to the exact configured password-update route. Other PKCE or
 *      magic-link routes require a separately authorized integration.
 *   2. Google OAuth — exchange the Supabase access_token with our backend
 *      (POST /auth/oauth/exchange) so role claims get injected into
 *      app_metadata before redirecting. This is the only safe way to handle
 *      OAuth without letting the frontend self-claim a role.
 *   3. Error — upstream error in the hash (expired link, denied consent, etc.).
 */
export function AuthCallback({ config: externalConfig }: AuthCallbackProps) {
  const router = useRouter();
  const ranRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (ranRef.current) return;
    ranRef.current = true;

    const config = externalConfig || getPortalConfig(window.location.pathname);
    const { hash, search } = window.location;
    const urlParams = new URLSearchParams(search);
    const nextPath = urlParams.get('next');
    const provider = urlParams.get('provider') || 'pkce';
    const hashParams = new URLSearchParams(hash.substring(1));

    // URL parameters select a supported route, never establish authorization.
    if (urlParams.has('error') || hashParams.has('error') ||
        urlParams.has('error_code') || hashParams.has('error_code') ||
        urlParams.getAll('provider').length > 1 || urlParams.getAll('next').length > 1) {
      void rejectCallback(config, router);
      return;
    }

    if (provider === 'google' && (nextPath === null || nextPath === config.dashboardPath)) {
      void exchangeWithBackend(config, config.dashboardPath, router);
      return;
    }

    // The existing recovery email points to this exact portal route. A
    // verified session allows navigation only, not proof of recovery or
    // permission to change credentials. The password issuer owns that check.
    if (provider === 'pkce' && nextPath === config.updatePasswordPath) {
      void continueToPasswordUpdate(config, router);
      return;
    }

    // No supported magic-link/dashboard exchange is configured here.
    void rejectCallback(config, router);
  }, [router, externalConfig]);

  const config = externalConfig || getPortalConfig(
    typeof window !== 'undefined' ? window.location.pathname : '/'
  );
  const isError = typeof window !== 'undefined'
    && new URLSearchParams(window.location.search).get('error');

  if (isError) {
    return (
      <div className="min-h-screen bg-[#09090b] flex items-center justify-center p-6 relative overflow-hidden font-sans text-white">
        <div className="w-full max-w-sm text-center">
          <div className="relative inline-block mb-8">
            <div className="relative w-20 h-20 rounded-3xl flex items-center justify-center shadow-2xl bg-rose-500/20">
              <AlertTriangle className="w-10 h-10 text-rose-400" />
            </div>
          </div>
          <h1 className="text-2xl font-black uppercase tracking-tight mb-4">
            No se pudo verificar el acceso
          </h1>
          <p className="text-sm text-gray-400 mb-6">Serás redirigido al inicio de sesión.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#09090b] flex items-center justify-center p-6 relative overflow-hidden font-sans text-white">
      <div className="fixed inset-0 -z-10 overflow-hidden pointer-events-none">
        <div
          className="absolute top-[-20%] right-[-10%] w-[70%] h-[70%] blur-[180px] rounded-full animate-pulse-soft opacity-10"
          style={{ backgroundColor: config.accentColor }}
        />
      </div>

      <div className="w-full max-w-sm text-center">
        <div className="relative inline-block mb-8 animate-pulse">
          <div
            className="absolute inset-0 blur-[30px] opacity-20"
            style={{ backgroundColor: config.accentColor }}
          />
          <div
            className="relative w-20 h-20 rounded-3xl flex items-center justify-center shadow-2xl"
            style={{ backgroundColor: config.accentColor }}
          >
            <ShieldCheck className="w-10 h-10 text-black" />
          </div>
        </div>

        <h1 className="text-2xl font-black uppercase tracking-tight mb-4">Verificando Acceso</h1>

        <div className="flex items-center justify-center gap-3 text-gray-400 text-sm font-bold tracking-widest uppercase">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Procesando Código</span>
        </div>
      </div>
    </div>
  );
}

async function continueToPasswordUpdate(
  config: PortalConfig,
  router: ReturnType<typeof useRouter>,
) {
  try {
    const { data, error } = await supabase.auth.getSession();
    const session = data?.session;
    if (error || !session?.access_token || !session.user) {
      throw new Error('Missing recovery session');
    }
    const { data: verified, error: verifyError } = await supabase.auth.getUser(session.access_token);
    const user = verified?.user;
    if (
      verifyError || !user || user.id !== session.user.id ||
      user.is_anonymous !== false ||
      user.app_metadata?.role !== config.role ||
      session.user.app_metadata?.role !== config.role ||
      (user.app_metadata?.entityId ?? null) !== (session.user.app_metadata?.entityId ?? null) ||
      user.app_metadata?.tad_driver_registration !== undefined ||
      session.user.app_metadata?.tad_driver_registration !== undefined
    ) {
      throw new Error('Incompatible recovery identity');
    }
    router.replace(config.updatePasswordPath);
  } catch {
    await rejectCallback(config, router);
  }
}

/**
 * Exchange the Supabase session (issued by Google OAuth) with our backend so
 * the user's role gets validated against the local DB and injected into
 * app_metadata. The backend returns a portal-shaped session payload identical
 * to /auth/login, which we persist into localStorage.
 */
async function exchangeWithBackend(
  config: PortalConfig,
  nextPath: string,
  router: ReturnType<typeof useRouter>,
) {
  try {
    // Wait one tick so supabase-js finishes writing the session to storage
    await new Promise((r) => setTimeout(r, 500));

    const { data: { session } } = await supabase.auth.getSession();
    if (!session || !session.access_token || !session.refresh_token) {
      throw new Error('Supabase no devolvió sesión tras OAuth.');
    }

    const exchangePayload = JSON.stringify({
      access_token: session.access_token,
      refresh_token: session.refresh_token || '',
      intended_role: config.role,
    });

    // A failed response does not prove that rotation did not occur. Never
    // replay this exchange against a second endpoint or follow a redirect.
    const res = await fetch('/api/proxy/auth/oauth/exchange', {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: exchangePayload,
    });
    if (!res.ok) {
      throw new Error('No se pudo validar tu cuenta.');
    }

    const data = await res.json();
    const token = data?.access_token;
    const refresh = data?.refresh_token;
    const user = data?.user;
    const needsOnboarding = data?.needsOnboarding === true;
    if (
      typeof token !== 'string' || !token || token.length > 8192 ||
      typeof refresh !== 'string' || !refresh || refresh.length > 8192 ||
      !user || user.id !== session.user.id || user.role !== config.role
    ) {
      throw new Error('La sesión autorizada no es válida.');
    }

    // Install the approved pair before publishing portal credentials. Do
    // not promote a raw OAuth session or silently continue after SDK failure.
    const { data: installed, error: setError } = await supabase.auth.setSession({
      access_token: token,
      refresh_token: refresh,
    });
    const freshSession = installed?.session;
    if (
      setError || !freshSession ||
      freshSession.access_token !== token ||
      freshSession.refresh_token !== refresh ||
      freshSession.user.id !== user.id ||
      freshSession.user.app_metadata?.role !== user.role ||
      (freshSession.user.app_metadata?.entityId ?? null) !== (user.entityId ?? null)
    ) {
      throw new Error('No se pudo instalar la sesión autorizada.');
    }

    writeSsrSessionCookie(freshSession);
    writeAccessTokenCookie(token);
    localStorage.setItem(config.tokenKey, token);
    localStorage.setItem(config.userKey, JSON.stringify(user));
    localStorage.setItem(`${config.tokenKey}_refresh`, refresh);

    // Track success for analytics
    if (hasCookieConsent('analytics')) {
      trackAnalyticsEvent('auth_login_attempt', {
        status: 'success',
        portal: config.role,
        method: 'google',
      });
    }

    // Redirect to onboarding if new advertiser, otherwise to dashboard
    // OAuth already created an advertiser record in PENDING_ONBOARDING.
    // Its owner must finish THAT profile, never the public signup form which
    // would try to create a duplicate identity/campaign.
    const redirectPath = needsOnboarding && config.role === 'ADVERTISER'
      ? '/advertiser/oauth/complete-profile'
      : needsOnboarding ? config.onboardingPath : nextPath;
    router.replace(redirectPath);
  } catch {
    await rejectCallback(config, router);
  }
}

async function rejectCallback(
  config: PortalConfig,
  router: ReturnType<typeof useRouter>,
) {
  const message = 'No se pudo completar el inicio de sesión. Inicia sesión nuevamente.';
  console.error('[AuthCallback] callback rejected');
  try {
    await supabase.auth.signOut({ scope: 'local' });
  } catch { /* best effort */ }
  [config.tokenKey, config.userKey, `${config.tokenKey}_refresh`,
    'tad_admin_token', 'tad_admin_user', 'tad_admin_token_refresh',
    'tad_advertiser_token', 'tad_advertiser_user', 'tad_advertiser_token_refresh',
    'tad_driver_token', 'tad_driver_user', 'tad_driver_token_refresh'].forEach(key => {
    try { localStorage.removeItem(key); } catch {}
  });
  try { clearAuthCookies(); } catch {}
  router.replace(`${config.loginPath}?error=${encodeURIComponent(message)}`);
}

// Silence unused-status hint while keeping the import surface narrow.
type _CallbackStatus = CallbackStatus;
