import {
  ExecutionContext,
  Injectable,
  UnauthorizedException,
  CanActivate,
  Logger,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { IS_PUBLIC_KEY } from "../decorators/public.decorator";
import { SupabaseService } from "../../supabase/supabase.service";
import { AdvertisersService } from "../../advertisers/advertisers.service";
import * as jwt from "jsonwebtoken";
import { createHash } from "node:crypto";
import { AuthUser } from "../auth.types";
import { PrismaService } from "../../prisma/prisma.service";
import { assertCommittedAdvertiserRegistration } from "../committed-advertiser-registration";
import {
  LEGACY_DRIVER_HUB_READ_KEY,
  verifyLegacyDriverIdentity,
} from "../legacy-driver-session";
import { BUSINESS_RULES } from "../../../common/constants/business-rules";

import { assertCommittedDriverSession } from "../committed-driver-session";

type VerifiedSession = { user: AuthUser; correlation?: unknown };

/**
 * SUPABASE AUTH GUARD — Política "Deny-by-Default".
 * Protege TODAS las rutas de la API globalmente (registrado en APP_GUARD).
 *
 * Flujo de validación (Híbrido):
 * 1. Validación LOCAL usando SUPABASE_JWT_SECRET o JWT_SECRET (< 1ms).
 * 2. Si falla, validamos contra la red de Supabase (> 200ms).
 *
 * Auth opcional en @Public(): si la petición trae un Bearer válido se puebla
 * `req.user` para que endpoints públicos puedan distinguir admins (p. ej.
 * POST /drivers); si no trae token o es inválido, la ruta sigue siendo pública
 * y `req.user` queda undefined. Nunca se lanza error en modo público.
 */
@Injectable()
export class SupabaseAuthGuard implements CanActivate {
  private readonly logger = new Logger(SupabaseAuthGuard.name);
  private readonly isDev: boolean;
  private readonly allowDevBypass: boolean;

  // Cache only opaque SHA-256 token digests, never raw bearer credentials.
  // The bounded LRU avoids indefinite process-memory growth with new sessions.
  private static sessionCache = new Map<
    string,
    VerifiedSession & { expiry: number }
  >();
  private static readonly MAX_CACHED_SESSIONS = 2_048;
  private static nextSessionCacheSweepAt = 0;
  private readonly CACHE_TTL_MS = 10000; // 10 seconds cache for same token

  private static cacheKey(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }

  private static getCachedSession(token: string): VerifiedSession | undefined {
    const key = SupabaseAuthGuard.cacheKey(token);
    const cache = SupabaseAuthGuard.sessionCache;
    const stored = cache.get(key);
    if (!stored) return undefined;
    if (stored.expiry <= Date.now()) {
      cache.delete(key);
      return undefined;
    }
    // Refresh LRU recency without extending the session validation TTL.
    cache.delete(key);
    cache.set(key, stored);
    return stored;
  }

  private cacheVerifiedSession(
    token: string,
    user: AuthUser,
    correlation?: unknown,
  ): void {
    const cache = SupabaseAuthGuard.sessionCache;
    const now = Date.now();
    // Decoding can only shorten or disable caching, never authorize a user.
    const claims = jwt.decode(token);
    if (
      !claims ||
      typeof claims === "string" ||
      typeof claims.exp !== "number" ||
      !Number.isFinite(claims.exp)
    )
      return;
    const expiry = Math.min(now + this.CACHE_TTL_MS, claims.exp * 1000);
    if (expiry <= now) return;

    // Bounded sweep only when full: avoid a linear scan per request at 10x.
    if (
      cache.size >= SupabaseAuthGuard.MAX_CACHED_SESSIONS &&
      now >= SupabaseAuthGuard.nextSessionCacheSweepAt
    ) {
      for (const [key, entry] of cache) {
        if (entry.expiry <= now) cache.delete(key);
      }
      SupabaseAuthGuard.nextSessionCacheSweepAt = now + this.CACHE_TTL_MS;
    }

    const key = SupabaseAuthGuard.cacheKey(token);
    cache.delete(key);
    cache.set(key, { user, correlation, expiry });
    if (cache.size > SupabaseAuthGuard.MAX_CACHED_SESSIONS) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }

  constructor(
    private reflector: Reflector,
    private supabaseService: SupabaseService,
    private configService: ConfigService,
    private advertisersService: AdvertisersService,
    private prisma: PrismaService,
  ) {
    this.isDev = process.env.NODE_ENV === "development";
    this.allowDevBypass = this.isDev && process.env.ALLOW_DEV_BYPASS === "true";

    const hasSecret = !!(
      this.configService.get("SUPABASE_JWT_SECRET") ||
      this.configService.get("JWT_SECRET")
    );
    if (!hasSecret) {
      this.logger.warn(
        "⚠️ [SECURITY] No hay JWT_SECRET configurado. Solo funcionará Estrategia 2 (Red).",
      );
    }
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      // Ruta pública: auth opcional. Se intenta poblar req.user, nunca se falla.
      await this.resolveRequestUser(context, false);
      return true;
    }

    await this.resolveRequestUser(context, true);
    return true;
  }

  // Identity verification may be cached, but registration authorization
  // must consult the current durable receipt on every correlated request.
  private async acceptVerifiedSession(
    request: { user?: AuthUser; supabaseSessionVerified?: boolean },
    strict: boolean,
    session: VerifiedSession,
    token?: string,
  ): Promise<void> {
    const { user, correlation } = session;
    try {
      await assertCommittedAdvertiserRegistration(
        this.prisma,
        correlation,
        user.id,
        user.role === "ADVERTISER" ? (user.entityId ?? null) : null,
      );
    } catch {
      delete request.user;
      this.logger.warn("ADVERTISER_REGISTRATION_AUTHORIZATION_DENIED");
      if (strict) {
        throw new UnauthorizedException("Sesión de anunciante inválida.");
      }
      return;
    }
    try {
      await assertCommittedDriverSession(
        this.prisma,
        undefined,
        user.id,
        user.role,
        user.entityId ?? null,
      );
    } catch {
      delete request.user;
      if (strict) {
        throw new UnauthorizedException("Sesión de conductor no autorizada.");
      }
      return;
    }
    request.user = user;
    request.supabaseSessionVerified = true;
    if (token !== undefined) {
      this.cacheVerifiedSession(token, user, correlation);
    }
  }

  /**
   * Valida el Bearer token y puebla `request.user`.
   * - strict=true (rutas protegidas): lanza UnauthorizedException ante cualquier fallo.
   * - strict=false (rutas @Public()): nunca lanza; si el token no es válido,
   *   simplemente deja `request.user` sin poblar.
   */
  private async resolveRequestUser(
    context: ExecutionContext,
    strict: boolean,
  ): Promise<void> {
    const request = context.switchToHttp().getRequest();
    // Never carry provenance into legacy sessions or the development bypass.
    delete request.supabaseSessionVerified;
    const authHeader =
      request.headers.authorization || request.headers.Authorization;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      if (strict) {
        this.logger.warn(
          `❌ [AUTH] Petición sin Header Authorization válido: ${request.url}`,
        );
        throw new UnauthorizedException("Token de acceso no válido o ausente.");
      }
      return;
    }

    const token = authHeader.split(" ")[1];

    // A hardware pairing JWT is NOT a Supabase user session. AuthModule signs
    // pairing tokens with the same configured secret used for local verification.
    // Reject before cache, network fallback, and the development bypass.
    // Reading an unverified claim is safe here because it can only DENY access.
    const tokenClaims = jwt.decode(token) as jwt.JwtPayload | null;
    if (
      tokenClaims?.type === "pairing" ||
      tokenClaims?.app_metadata?.tad_driver_registration !== undefined
    ) {
      // Pending identities are not business sessions, regardless of role.
      delete request.user;
      if (strict) {
        throw new UnauthorizedException("Token de sesión no válido.");
      }
      return;
    }

    // Legacy password login intentionally issues an API-signed advertiser JWT
    // with no Supabase session_id / "authenticated" audience. Route only this
    // exact untrusted SHAPE to the independently signed+DB-backed verifier.
    // Decoding claims here is solely a dispatch hint, NEVER authorization.
    // Invalid/expired tokens fail closed without falling back to Supabase.
    const looksLikeLegacyAdvertiser =
      tokenClaims?.role === "ADVERTISER" &&
      tokenClaims?.app_metadata?.role === "ADVERTISER" &&
      tokenClaims.session_id === undefined;
    if (looksLikeLegacyAdvertiser) {
      // Public endpoints perform their own optional/business validation.
      // Avoid double DB reads on /advertisers/session, which verifies itself.
      if (!strict) return;
      try {
        const verified =
          await this.advertisersService.verifyAdvertiserSession(token);
        if (typeof tokenClaims.email !== "string" || !tokenClaims.email) {
          throw new UnauthorizedException("Sesión de anunciante inválida.");
        }
        request.user = {
          id: verified.advertiserId,
          email: tokenClaims.email, // signature and DB email already verified
          role: verified.role,
          entityId: verified.advertiserId,
        };
        return;
      } catch {
        throw new UnauthorizedException("Sesión de anunciante inválida.");
      }
    }

    // Password-login identity is supported only on explicitly opted-in reads.
    // Never fall back to another issuer or reuse a cached authorization.
    if (tokenClaims?.role === "DRIVER") {
      if (!strict) return;
      const allowed = this.reflector.get<boolean>(
        LEGACY_DRIVER_HUB_READ_KEY,
        context.getHandler(),
      );
      if (
        allowed !== true ||
        request.method !== "GET" ||
        authHeader !== "Bearer " + token
      ) {
        throw new UnauthorizedException("Sesión de conductor inválida.");
      }
      const secret =
        this.configService.get<string>("SUPABASE_JWT_SECRET") ||
        this.configService.get<string>("JWT_SECRET");
      try {
        const verified = await verifyLegacyDriverIdentity(
          token,
          secret,
          this.prisma,
        );
        const { INITIAL, ACTIVE } = BUSINESS_RULES.STATUS.DRIVER;
        if (verified.status !== INITIAL && verified.status !== ACTIVE) {
          throw new UnauthorizedException("Sesión de conductor inválida.");
        }
        request.user = {
          id: verified.driverId,
          email: "",
          role: verified.role,
          entityId: verified.driverId,
        };
        return;
      } catch {
        throw new UnauthorizedException("Sesión de conductor inválida.");
      }
    }

    // --- CACHE LOOKUP ---
    const activation = tokenClaims?.app_metadata?.tad_driver_activation;
    const requiresFreshDriverProof =
      activation !== undefined || tokenClaims?.app_metadata?.role === "DRIVER";
    const cachedSession = requiresFreshDriverProof
      ? undefined
      : SupabaseAuthGuard.getCachedSession(token);
    if (cachedSession) {
      return this.acceptVerifiedSession(request, strict, cachedSession);
    }

    const jwtSecret =
      this.configService.get<string>("SUPABASE_JWT_SECRET") ||
      this.configService.get<string>("JWT_SECRET");

    // --- ESTRATEGIA 1: Validación Local JWT ---
    if (jwtSecret && !requiresFreshDriverProof) {
      try {
        const decodedToken = jwt.decode(token, { complete: true });
        const alg = (decodedToken?.header?.alg || "HS256") as jwt.Algorithm;

        const isSymmetricSecret =
          !jwtSecret.includes("BEGIN PUBLIC KEY") &&
          !jwtSecret.includes("BEGIN CERTIFICATE");
        const isAsymmetricAlg =
          alg.startsWith("RS") || alg.startsWith("ES") || alg.startsWith("PS");

        if (isAsymmetricAlg && isSymmetricSecret) {
          // Skip Strategy 1: Cannot verify asymmetric token with a symmetric secret
          // Lo silenciamos para evitar spam en consola ya que es un flujo esperado (ES256 en lugar de HS256)
        } else {
          const payload = jwt.verify(token, jwtSecret, {
            algorithms: [alg, "HS256", "HS384", "HS512"],
            // The shared JWT secret must not make other application tokens
            // (pairing, service tokens) acceptable as Supabase user sessions.
            audience: "authenticated",
          }) as jwt.JwtPayload;

          // Supabase user access JWTs carry a session_id and a top-level
          // "authenticated" role; application RBAC lives in app_metadata.
          // This prevents other locally signed JWTs from becoming sessions.
          if (
            typeof payload.sub !== "string" ||
            !payload.sub ||
            typeof payload.session_id !== "string" ||
            !payload.session_id ||
            payload.role !== "authenticated"
          ) {
            throw new UnauthorizedException(
              "JWT sin sesión de usuario válida.",
            );
          }

          if (payload) {
            // Return the authorization promise without awaiting inside the
            // signature-verification catch: denial must not trigger fallback.
            return this.acceptVerifiedSession(
              request,
              strict,
              {
                user: {
                  id: payload.sub,
                  email: payload.email,
                  role: payload.app_metadata?.role || payload.role || "GUEST",
                  entityId: payload.app_metadata?.entityId || null,
                },
                correlation: payload.app_metadata?.tad_onboarding_reservation,
              },
              token,
            );
          }
        }
      } catch (err: unknown) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        const errName = err instanceof Error ? err.name : "";

        if (errName === "TokenExpiredError") {
          if (strict) {
            this.logger.warn(`🛑 [AUTH] TOKEN EXPIRADO: ${errorMessage}`);
            throw new UnauthorizedException("Tu sesión ha expirado.");
          }
          // En modo público seguimos a Estrategia 2 (Red) por si Supabase renueva/acepta.
        } else {
          // If it's a configuration issue with the secret/algorithm, we log it more clearly
          const isAlgError = errorMessage.toLowerCase().includes("algorithm");
          if (isAlgError) {
            this.logger.verbose(
              `[AUTH] Estrategia 1 falló (Algoritmo incompatible o Secret mal configurado: ${errorMessage}). Intentando Estrategia 2...`,
            );
          } else {
            this.logger.verbose(
              `[AUTH] Estrategia 1 falló (${errorMessage}). Intentando Estrategia 2 (Red)...`,
            );
          }
        }
      }
    }

    // --- ESTRATEGIA 2: Validación vía Supabase SDK (Red) ---
    try {
      // Use anon/publishable client for getUser() — service role key may be
      // in sb_secret_ format which GoTrue rejects as "Unregistered API key".
      const supabase =
        this.supabaseService.getAnonClient() ||
        this.supabaseService.getClient();
      const { data, error } = await supabase.auth.getUser(token);

      if (!error && data.user) {
        if (data.user.app_metadata?.tad_driver_registration !== undefined) {
          delete request.user;
          if (strict) {
            // Return a rejected promise so the network catch cannot fall back.
            return Promise.reject(
              new UnauthorizedException("Registro de conductor pendiente."),
            );
          }
          return;
        }
        const currentActivation = data.user.app_metadata?.tad_driver_activation;
        if (activation !== undefined || currentActivation !== undefined) {
          // Correlated sessions require fresh provider metadata AND the exact
          // committed business receipt. Never use a cached activation decision.
          try {
            if (
              activation !== currentActivation ||
              data.user.app_metadata?.role !== "DRIVER" ||
              data.user.app_metadata?.tad_onboarding_reservation !==
                undefined ||
              tokenClaims?.app_metadata?.role !== "DRIVER" ||
              tokenClaims?.sub !== data.user.id ||
              tokenClaims?.app_metadata?.entityId !==
                data.user.app_metadata?.entityId
            ) {
              throw new UnauthorizedException(
                "Sesión de conductor no autorizada.",
              );
            }
            await assertCommittedDriverSession(
              this.prisma,
              currentActivation,
              data.user.id,
              data.user.app_metadata?.role || "GUEST",
              data.user.app_metadata?.entityId ?? null,
            );
          } catch {
            delete request.user;
            if (strict) {
              return Promise.reject(
                new UnauthorizedException("Sesión de conductor no autorizada."),
              );
            }
            return;
          }
          // Already validated live ownership and receipt; never cache.
          request.user = {
            id: data.user.id,
            email: data.user.email ?? "",
            role: "DRIVER",
            entityId: data.user.app_metadata?.entityId,
          };
          request.supabaseSessionVerified = true;
          return;
        }
        // Only server-returned app_metadata may authorize application roles.
        // JWT claims can be stale after an admin revokes a role or entity link.
        // Never restore revoked privileges from the presented token.
        const roleFromMeta = data.user.app_metadata?.role || "GUEST";
        const entityId = data.user.app_metadata?.entityId || null;

        // As above, authorization denial is terminal, not a network failure.
        return this.acceptVerifiedSession(
          request,
          strict,
          {
            user: {
              id: data.user.id,
              email: data.user.email ?? "",
              role: roleFromMeta,
              entityId,
            },
            correlation: data.user.app_metadata?.tad_onboarding_reservation,
          },
          roleFromMeta === "DRIVER" ? undefined : token,
        );
      }

      if (error) {
        this.logger.warn(
          `❌ [AUTH] ESTRATEGIA 2 RECHAZÓ TOKEN: ${error.message}`,
        );
      }
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `❌ [AUTH] ESTRATEGIA 2 ERROR CRÍTICO: ${errorMessage}`,
      );
    }

    // --- ESTRATEGIA 3: DEV BYPASS ---
    if (this.allowDevBypass) {
      const decoded = jwt.decode(token) as jwt.JwtPayload;
      if (
        decoded &&
        decoded.app_metadata?.tad_onboarding_reservation === undefined &&
        decoded.app_metadata?.tad_driver_activation === undefined &&
        decoded.app_metadata?.role !== "DRIVER"
      ) {
        this.logger.warn(`🚩 [AUTH] DEV BYPASS UTILIZADO: ${decoded.email}`);
        request.user = {
          id: decoded.sub || "dev-user",
          email: decoded.email || "dev@local",
          role: decoded.app_metadata?.role || decoded.role || "GUEST",
          entityId: decoded.app_metadata?.entityId || null,
        };
        return;
      }
    }

    if (strict) {
      throw new UnauthorizedException("Sesión inválida.");
    }
  }
}
