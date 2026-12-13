import {
  AUTH_COOKIE_MAX_AGE,
  readAccessTokenCookie,
} from "@tad/services/session-cookies";
import { isPublicLegalPath } from "@tad/services/cookie-consent";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";

const LOGIN_PATH = "/driver/login";
const DASHBOARD_PATH = "/driver/dashboard";
const EXPECTED_ROLE = "DRIVER";
const PUBLIC_PATHS = [
  LOGIN_PATH,
  "/register",
  "/driver/auth/callback",
  "/driver/onboarding",
  "/check-in",
  "/login",
];

function decodeTokenRole(token: string): string {
  try {
    const payloadBase64 = token.split(".")[1];
    if (!payloadBase64) return "GUEST";
    const decoded = JSON.parse(
      atob(payloadBase64.replace(/-/g, "+").replace(/_/g, "/")),
    );
    return decoded.app_metadata?.role || decoded.role || "GUEST";
  } catch {
    return "GUEST";
  }
}

/**
 * Read the access token from the canonical @supabase/ssr cookie
 * (sb-<ref>-auth-token, base64url JSON) first, then the legacy sb-access-token.
 */
function extractAccessToken(request: NextRequest): string | null {
  return readAccessTokenCookie(request.cookies.getAll());
}

type SessionDecision = "verified" | "rejected" | "unavailable";

/** Ask the configured password-session issuer, never trust decoded identity. */
async function verifyLegacySession(token: string): Promise<SessionDecision> {
  if (!token || token.length > 8192) return "rejected";
  const configured =
    process.env.INTERNAL_BACKEND_URL ||
    process.env.BACKEND_INTERNAL_URL ||
    process.env.BACKEND_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    "https://tad.api.ibusiness.com.do/api/v1";
  try {
    const url = new URL(configured);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password
    ) {
      return "unavailable";
    }
    const basePath = url.pathname
      .replace(/\/api\/v1\/?$/, "")
      .replace(/\/api\/?$/, "")
      .replace(/\/$/, "");
    url.pathname = basePath + "/api/v1/drivers/session";
    url.search = "";
    url.hash = "";
    const response = await fetch(url.toString(), {
      method: "GET",
      headers: { Authorization: "Bearer " + token },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) {
      return [400, 401, 403, 422].includes(response.status)
        ? "rejected"
        : "unavailable";
    }
    const data: unknown = await response.json();
    if (!data || typeof data !== "object") return "unavailable";
    const valid =
      "role" in data &&
      data.role === EXPECTED_ROLE &&
      "driverId" in data &&
      typeof data.driverId === "string" &&
      !!data.driverId.trim() &&
      "status" in data &&
      (data.status === "OPERATIVO" || data.status === "PENDIENTE_PAGO");
    return valid ? "verified" : "rejected";
  } catch {
    return "unavailable";
  }
}

/** No session deletion or login redirect on an infrastructure failure. */
function unavailableResponse() {
  return new NextResponse(
    "No se pudo verificar la sesión. Reintenta cuando vuelva la conexión.",
    {
      status: 503,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "text/plain; charset=utf-8",
        "Retry-After": "30",
      },
    },
  );
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (isPublicLegalPath(pathname)) return NextResponse.next();
  const sessionToken = extractAccessToken(request);
  const quickRole = sessionToken ? decodeTokenRole(sessionToken) : "GUEST";
  const canonical = request.cookies
    .getAll()
    .some((cookie) => /^sb-.+-auth-token(?:\.\d+)?$/.test(cookie.name));

  const isEntry =
    pathname === "/" || pathname === LOGIN_PATH || pathname === "/login";
  if (isEntry && (!sessionToken || quickRole !== EXPECTED_ROLE)) {
    return NextResponse.next();
  }

  // Decoded claims are only a routing hint, never an entry authorization.
  if (isEntry && sessionToken) {
    if (!canonical) {
      if ((await verifyLegacySession(sessionToken)) === "verified") {
        return NextResponse.redirect(new URL(DASHBOARD_PATH, request.url));
      }
      return NextResponse.next();
    }
  }

  // 3. Static assets bypass (PWA icons and other public assets)
  if (
    pathname.startsWith("/icons/") ||
    pathname.startsWith("/_next/") ||
    pathname === "/tad-logo-dark-mode.svg" ||
    pathname === "/favicon.ico"
  ) {
    return NextResponse.next();
  }

  // 4. Auth Callback bypass
  if (pathname.includes("/auth/callback")) {
    return NextResponse.next();
  }

  // 5. Public paths (onboarding, legal, check-in)
  if (
    !isEntry &&
    PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/"))
  ) {
    return NextResponse.next();
  }

  // A new server navigation requires an issuer-verified session. Offline
  // recovery belongs to the existing local shell, not decoded JWT claims.
  if (!sessionToken) {
    return NextResponse.redirect(new URL(LOGIN_PATH, request.url));
  }

  if (!canonical) {
    if (quickRole !== EXPECTED_ROLE) {
      return NextResponse.redirect(new URL(LOGIN_PATH, request.url));
    }
    const decision = await verifyLegacySession(sessionToken);
    if (decision === "verified") return NextResponse.next();
    if (decision === "unavailable") return unavailableResponse();
    return NextResponse.redirect(new URL(LOGIN_PATH, request.url));
  }

  let response = NextResponse.next({ request: { headers: request.headers } });
  let decision: SessionDecision = "unavailable";

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (supabaseUrl && supabaseAnonKey) {
    try {
      const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll(cookiesToSet) {
            cookiesToSet.forEach(({ name, value }) =>
              request.cookies.set(name, value),
            );
            response = NextResponse.next({
              request: { headers: request.headers },
            });
            cookiesToSet.forEach(({ name, value, options }) =>
              response.cookies.set(name, value, {
                ...options,
                maxAge: value ? AUTH_COOKIE_MAX_AGE : 0,
                sameSite: "lax",
                secure:
                  process.env.NODE_ENV === "production" ||
                  request.nextUrl.protocol === "https:",
              }),
            );
          },
        },
      });
      const { data, error } = await supabase.auth.getUser();
      if (!error) {
        const role = data?.user?.app_metadata?.role || data?.user?.role;
        decision = role === EXPECTED_ROLE ? "verified" : "rejected";
      } else if ([400, 401, 403, 422].includes(error.status ?? 0)) {
        decision = "rejected";
      }
    } catch {
      decision = "unavailable";
    }
  }

  if (isEntry) {
    if (decision !== "verified") return response;
    const target = new URL(DASHBOARD_PATH, request.url);
    const redirect = NextResponse.redirect(target);
    for (const cookie of response.cookies.getAll()) {
      redirect.cookies.set(cookie);
    }
    return redirect;
  }

  if (decision === "unavailable") return unavailableResponse();
  if (decision === "rejected") {
    const target = new URL(LOGIN_PATH, request.url);
    const redirect = NextResponse.redirect(target);
    for (const cookie of response.cookies.getAll()) {
      redirect.cookies.set(cookie);
    }
    return redirect;
  }

  return response;
}

export const config = {
  matcher: [
    // Excluir PWA Service Worker, Workbox assets, y recursos estáticos públicos
    // para evitar redirects que rompan el registro del SW (SecurityError).
    "/((?!api|_next/static|_next/image|_next/data|favicon\\.svg|manifest\\.json|sw\\.js|service-worker\\.js|workbox-.*\\.js|icons/).*)",
  ],
};
