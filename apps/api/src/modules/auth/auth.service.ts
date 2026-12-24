import {
  Injectable,
  UnauthorizedException,
  Logger,
  ForbiddenException,
  HttpException,
  HttpStatus,
  BadRequestException,
  NotFoundException,
} from "@nestjs/common";
import { SupabaseService } from "../supabase/supabase.service";
import { PrismaService } from "../prisma/prisma.service";
import { LoginDto } from "./dto/login.dto";
import { JwtService } from "@nestjs/jwt";
import * as bcrypt from "bcrypt";
import {
  BCRYPT_ROUNDS,
  BUSINESS_RULES,
} from "../../common/constants/business-rules";
import { OAuthExchangeDto, OAuthPortalRole } from "./dto/oauth-exchange.dto";
import { assertCommittedAdvertiserRegistration } from "./committed-advertiser-registration";
import {
  matchesInitialPasswordSession,
  matchesVerifiedBusinessAccess,
  renewVerifiedBusinessSession,
} from "./verified-session-renewal.candidate";

type MaintenanceIdentity = {
  id: string;
  email?: string;
  is_anonymous?: boolean;
  app_metadata?: Record<string, unknown>;
};

// The legacy maintenance paths cannot reconcile correlated identities.
// Never replace an existing incompatible role/entity through email matching.
function assertMaintenanceMetadata(
  user: MaintenanceIdentity,
  target: { role: string; entityId: string },
): void {
  const meta = user.app_metadata;
  if (
    user.is_anonymous === true ||
    meta?.tad_driver_registration !== undefined ||
    meta?.tad_driver_activation !== undefined ||
    meta?.tad_onboarding_reservation !== undefined ||
    (meta?.role !== undefined &&
      meta.role !== "GUEST" &&
      meta.role !== target.role) ||
    (meta?.entityId != null &&
      (meta.entityId !== target.entityId || meta.role !== target.role))
  ) {
    throw new ForbiddenException("Identity requires individual reconciliation");
  }
}

// Containment until the durable subject registry is deployed. Never infer a
// different role from email, or clear an existing entity binding.
function assertCompatibleSessionRole(
  meta: Record<string, unknown> | undefined,
  role: string,
  entityId: string | null,
): void {
  if (
    (role === "ADMIN" && meta?.role !== "ADMIN") ||
    (meta?.role !== undefined && meta.role !== "GUEST" && meta.role !== role) ||
    (meta?.entityId != null &&
      (meta.entityId !== entityId || meta.role !== role))
  ) {
    throw new ForbiddenException("Identity requires individual reconciliation");
  }
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
  ) {}

  async login(dto: LoginDto) {
    this.logger.log(`🔐 Intentando login para: ${dto.email}`);

    try {
      const anonClient = this.supabaseService.createIsolatedAnonClient();

      if (!anonClient) {
        this.logger.error(
          "❌ SUPABASE_ANON_KEY no configurada — no se puede autenticar contra Supabase.",
        );
        throw new Error(
          "Autenticación no disponible: falta SUPABASE_ANON_KEY en la configuración del servidor.",
        );
      }

      // 1. Intentar login en Supabase (debe usar la clave pública/anon, GoTrue rechaza service_role)
      const { data, error } = await anonClient.auth.signInWithPassword({
        email: dto.email,
        password: dto.password,
      });

      if (error || !data.session || !data.user) {
        this.logger.error(
          `❌ Fallo Login Supabase: ${dto.email} - ${error?.message}`,
        );
        throw new UnauthorizedException("Credenciales inválidas");
      }

      // Pending driver registrations cannot use generic role inference.
      if (
        data.user.app_metadata?.tad_driver_registration !== undefined ||
        data.user.app_metadata?.tad_driver_activation !== undefined
      ) {
        throw new ForbiddenException("Registro de conductor pendiente.");
      }

      const userId = data.user.id;
      const email = data.user.email;

      if (!email) {
        throw new Error(
          "El usuario autenticado no tiene email devuelto por Supabase",
        );
      }

      // 2. Buscar rol en base de datos local
      this.logger.debug(`🔍 Buscando rol para ${email} en base de datos...`);

      // A database failure must not be interpreted as an absent identity.
      // Otherwise a partial outage can silently change role resolution.
      const [adminUser, advertiser, driver] = await Promise.all([
        this.prisma.user.findUnique({ where: { email } }),
        this.prisma.advertiser.findUnique({ where: { email } }),
        // F1 FIX: identity is verified from the authenticated Supabase user id.
        // A driver is only that identity when its authUserId matches the
        // signed-in user. The old phone-prefix lookup allowed one account to
        // inherit another driver's identity. Unlinked accounts are denied.
        this.prisma.driver.findUnique({ where: { authUserId: userId } }),
      ]);

      if (driver && (adminUser?.role === "ADMIN" || advertiser)) {
        throw new ForbiddenException(
          "Identity requires individual reconciliation",
        );
      }
      if (adminUser?.role === "ADMIN" && advertiser) {
        throw new ForbiddenException(
          "Identity requires individual reconciliation",
        );
      }

      // Determinar rol e ID de entidad
      let role: "GUEST" | "ADMIN" | "ADVERTISER" | "DRIVER" = "GUEST";
      let entityId: string | null = null;

      if (adminUser?.role === "ADMIN") {
        role = "ADMIN";
        if (data.user.app_metadata?.entityId === adminUser.id) {
          entityId = adminUser.id;
        }
        this.logger.debug(`Found Admin User with role: ${role}`);
      } else if (advertiser) {
        role = "ADVERTISER";
        entityId = advertiser.id;
        this.logger.debug(`Found Advertiser with ID: ${entityId}`);
      } else if (driver) {
        role = "DRIVER";
        entityId = driver.id;
        this.logger.debug(`Found Driver with ID: ${entityId}`);
      }

      await assertCommittedAdvertiserRegistration(
        this.prisma,
        data.user.app_metadata?.tad_onboarding_reservation,
        userId,
        role === "ADVERTISER" ? entityId : null,
      );

      if (role === "GUEST") {
        this.logger.warn(`🚫 Usuario sin rol asignado en DB: ${email}`);
        throw new ForbiddenException(
          "Tu cuenta no tiene un rol asignado en la plataforma.",
        );
      }

      assertCompatibleSessionRole(data.user.app_metadata, role, entityId);
      // A generic email login cannot produce a committed DRIVER session.
      // The dedicated driver flow owns the activation correlation.
      if (role === "DRIVER") {
        throw new ForbiddenException(
          "Identity requires individual reconciliation",
        );
      }
      if (
        !matchesInitialPasswordSession(
          data.session.access_token,
          data.user,
          data.session.user,
          data.session.refresh_token,
        )
      ) {
        throw new ForbiddenException("No se pudo verificar la sesión inicial.");
      }

      const authorization = {
        subject: userId,
        role,
        entityId,
        advertiserCorrelation:
          data.user.app_metadata?.tad_onboarding_reservation,
      };

      // 3. Inyectar Custom Claims en app_metadata SYNCHRONOUSLY before returning token
      // This ensures the Supabase user record has the correct role for subsequent getUser calls
      this.logger.debug(
        `💉 Inyectando metadata: role=${role}, entityId=${entityId}`,
      );
      const { error: updateError } = await this.supabaseService
        .getClient()
        .auth.admin.updateUserById(userId, {
          app_metadata: { role, entityId },
        });
      if (updateError) {
        this.logger.error(
          `No se pudieron actualizar claims de autorización para ${email}: ${updateError.message}`,
        );
        throw new ForbiddenException(
          "No se pudo establecer una sesión autorizada. Intenta nuevamente.",
        );
      }

      const renewed = await renewVerifiedBusinessSession(
        { createIsolatedAnonClient: () => anonClient },
        data.session.access_token,
        data.session.refresh_token,
        authorization,
      );
      if (renewed.kind !== "verified") {
        this.logger.error("No se pudo renovar la sesión autorizada");
        throw new ForbiddenException(
          "No se pudo establecer una sesión autorizada. Intenta nuevamente.",
        );
      }

      await assertCommittedAdvertiserRegistration(
        this.prisma,
        authorization.advertiserCorrelation,
        userId,
        role === "ADVERTISER" ? entityId : null,
      );

      this.logger.log(
        `✅ Login exitoso: ${email} | Rol: ${role} | Entity: ${entityId || "N/A"}`,
      );
      const accessToken = renewed.accessToken;
      const refreshToken = renewed.refreshToken;

      return {
        access_token: accessToken,
        refresh_token: refreshToken,
        user: {
          id: userId,
          email: email,
          role: role,
          entityId: entityId,
        },
      };
    } catch (error) {
      this.logger.error(
        `💥 ERROR CRÍTICO EN LOGIN: ${error.message}`,
        error.stack,
      );
      if (
        error instanceof UnauthorizedException ||
        error instanceof ForbiddenException
      ) {
        throw error;
      }
      throw new HttpException(
        {
          status: HttpStatus.INTERNAL_SERVER_ERROR,
          error: "Error interno en el proceso de autenticación",
        },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  private withoutPassword<T extends { password: string | null }>(
    record: T,
  ): Omit<T, "password"> {
    const { password, ...profile } = record;
    // Never serialize legacy credentials, including password hashes.
    void password;
    return profile;
  }

  async getProfile(userId: string) {
    // FIX A-4: También paralelizar getProfile
    const [user, advertiser, driver] = await Promise.all([
      this.prisma.user.findFirst({ where: { id: userId } }),
      this.prisma.advertiser.findFirst({ where: { id: userId } }),
      this.prisma.driver.findFirst({ where: { id: userId } }),
    ]);

    if (user) return { ...this.withoutPassword(user), role: user.role };
    if (advertiser)
      return { ...this.withoutPassword(advertiser), role: "ADVERTISER" };
    if (driver) return { ...this.withoutPassword(driver), role: "DRIVER" };

    return { id: userId, role: "GUEST" };
  }

  private async changeOwnPassword(
    userId: string,
    currentPassword: string,
    password: string,
    accessToken: string,
  ): Promise<void> {
    let client: ReturnType<SupabaseService["createIsolatedAnonClient"]>;
    try {
      client = this.supabaseService.createIsolatedAnonClient();
    } catch {
      throw new HttpException(
        "Password verification unavailable",
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    if (!client) {
      throw new HttpException(
        "Password verification unavailable",
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    let temporarySession = false;
    try {
      // Recheck the actual bearer with Auth, not a cached role or email claim.
      const { data: identity, error: identityError } =
        await client.auth.getUser(accessToken);
      if (identityError || identity.user?.id !== userId) {
        throw new UnauthorizedException("Password verification failed");
      }

      const email = identity.user.email;
      const phone = identity.user.phone;
      if (!email && !phone) {
        throw new UnauthorizedException("Password verification failed");
      }

      const { data: verified, error: verificationError } =
        await client.auth.signInWithPassword(
          email
            ? { email, password: currentPassword }
            : { phone: phone!, password: currentPassword },
        );
      temporarySession = !!verified.session;
      if (
        verificationError ||
        !verified.session ||
        verified.user?.id !== userId ||
        verified.session.user.id !== userId
      ) {
        throw new UnauthorizedException("Password verification failed");
      }

      // Use the verified user session instead of a privileged admin update.
      const { data: updated, error: updateError } =
        await client.auth.updateUser({ password });
      if (updateError || updated.user?.id !== userId) {
        throw new BadRequestException("Password update failed");
      }
      this.logger.log("PROFILE_PASSWORD_CHANGED");
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      this.logger.warn("PROFILE_PASSWORD_VERIFICATION_UNAVAILABLE");
      throw new HttpException(
        "Password verification unavailable",
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    } finally {
      if (temporarySession) {
        try {
          // Only revoke the temporary session, never all of the user's devices.
          const { error } = await client.auth.signOut({ scope: "local" });
          if (error)
            this.logger.warn("PROFILE_PASSWORD_SESSION_CLEANUP_FAILED");
        } catch {
          this.logger.warn("PROFILE_PASSWORD_SESSION_CLEANUP_FAILED");
        }
      }
    }
  }

  async updateProfile(
    userId: string,
    data: { name?: string; password?: string; currentPassword?: string },
    supabaseAccessToken?: string,
  ) {
    if (data.password !== undefined) {
      if (typeof data.password !== "string" || !data.password) {
        throw new BadRequestException("New password is required");
      }
      if (typeof data.currentPassword !== "string" || !data.currentPassword) {
        throw new BadRequestException(
          "Current password is required to change password",
        );
      }
      if (!supabaseAccessToken) {
        throw new ForbiddenException(
          "A verified Supabase session is required to change password",
        );
      }
      await this.changeOwnPassword(
        userId,
        data.currentPassword,
        data.password,
        supabaseAccessToken,
      );
    }

    // 2. Update name in respective table
    if (data.name) {
      const [user, advertiser, driver] = await Promise.all([
        this.prisma.user.findFirst({ where: { id: userId } }),
        this.prisma.advertiser.findFirst({ where: { id: userId } }),
        this.prisma.driver.findFirst({ where: { id: userId } }),
      ]);

      if (user) {
        await this.prisma.user.update({
          where: { id: userId },
          data: { name: data.name },
        });
      } else if (advertiser) {
        await this.prisma.advertiser.update({
          where: { id: userId },
          data: { contactName: data.name },
        });
      } else if (driver) {
        await this.prisma.driver.update({
          where: { id: userId },
          data: { fullName: data.name },
        });
      } else {
        throw new HttpException(
          "User not found in any role table",
          HttpStatus.NOT_FOUND,
        );
      }
    }

    return this.getProfile(userId);
  }

  async seedAdminUser() {
    this.logger.log("🔐 Seeding users must be done via Supabase Dashboard");
  }

  /**
   * Exchange a Supabase access_token (issued by Google OAuth) for a portal session.
   *
   * Flow:
   *   1. Validate the Supabase JWT signature locally when it is signed with
   *      the configured legacy HS256 secret. Asymmetric Supabase access tokens
   *      are verified by GoTrue through the public client instead.
   *   2. Look up the user's role in the local DB (Admin → User table, Advertiser → Advertiser table).
   *   3. If the user exists and their role matches `intended_role`, inject
   *      app_metadata.role / app_metadata.entityId into Supabase so subsequent
   *      JWT validations carry the right claims (idempotent).
   *   4. Return a portal-shaped session payload matching /auth/login.
   *
   * SECURITY: This endpoint only ATTESTS the role — it cannot grant it.
   * If the user has no row in the corresponding table, the call is rejected
   * with 403 even if Google says the email is valid. This prevents account
   * squatting via OAuth.
   */
  async exchangeOAuth(dto: OAuthExchangeDto) {
    this.logger.log(`🔐 OAuth exchange attempt → role=${dto.intended_role}`);

    // Verify every OAuth token against the configured Supabase Auth project.
    // A generic application JWT_SECRET must never authorize a Supabase identity.
    const anonClient = this.supabaseService.createIsolatedAnonClient();
    if (!anonClient) {
      throw new UnauthorizedException(
        "Autenticación de Supabase no disponible.",
      );
    }
    const { data, error } = await anonClient.auth.getUser(dto.access_token);
    if (error || !data.user?.id || !data.user.email) {
      throw new UnauthorizedException("Token de Supabase inválido o expirado.");
    }
    if (
      data.user.app_metadata?.tad_driver_registration !== undefined ||
      data.user.app_metadata?.tad_driver_activation !== undefined
    ) {
      throw new ForbiddenException("Registro de conductor pendiente.");
    }
    const payload = {
      sub: data.user.id,
      email: data.user.email,
      name:
        data.user.user_metadata?.full_name ||
        data.user.user_metadata?.name ||
        data.user.email,
      app_metadata: data.user.app_metadata,
    };

    const email: string | undefined = payload?.email;
    const userId: string | undefined = payload?.sub;
    if (!email || !userId) {
      throw new BadRequestException(
        "El token de Supabase no contiene email/sub.",
      );
    }

    this.logger.debug(`🔍 OAuth token verified for ${email}`);

    // Correlated advertisers must never enter the admin path. Keep the
    // existing receipt check before any business lookup or write.
    if (dto.intended_role === OAuthPortalRole.ADMIN) {
      await assertCommittedAdvertiserRegistration(
        this.prisma,
        payload.app_metadata?.tad_onboarding_reservation,
        userId,
        null,
      );
    }
    const currentMeta = payload.app_metadata;
    const intendedRole = dto.intended_role;
    if (
      (intendedRole === OAuthPortalRole.ADMIN &&
        currentMeta?.role !== "ADMIN") ||
      (currentMeta?.role !== undefined &&
        currentMeta.role !== "GUEST" &&
        currentMeta.role !== intendedRole)
    ) {
      throw new ForbiddenException(
        "Identity requires individual reconciliation",
      );
    }
    const linkedDriver = await this.prisma.driver.findUnique({
      where: { authUserId: userId },
      select: { id: true },
    });
    if (linkedDriver) {
      throw new ForbiddenException(
        "Identity requires individual reconciliation",
      );
    }

    let resolvedRole: "ADMIN" | "ADVERTISER" | null = null;
    let entityId: string | null = null;
    let profile: {
      role: string;
      fullName?: string;
      contactName?: string;
      name?: string;
      status?: string;
    } | null = null;

    if (dto.intended_role === OAuthPortalRole.ADMIN) {
      const adminUser = await this.prisma.user.findUnique({ where: { email } });
      if (adminUser?.role === "ADMIN") {
        const advertiser = await this.prisma.advertiser.findUnique({
          where: { email },
          select: { id: true },
        });
        if (advertiser) {
          throw new ForbiddenException(
            "Identity requires individual reconciliation",
          );
        }
        resolvedRole = "ADMIN";
        if (currentMeta?.entityId === adminUser.id) entityId = adminUser.id;
        profile = { ...adminUser, role: resolvedRole };
      }
    } else if (dto.intended_role === OAuthPortalRole.ADVERTISER) {
      const adminUser = await this.prisma.user.findUnique({
        where: { email },
        select: { role: true },
      });
      if (adminUser?.role === "ADMIN") {
        throw new ForbiddenException(
          "Identity requires individual reconciliation",
        );
      }
      const advertiser = await this.prisma.advertiser.findUnique({
        where: { email },
      });
      await assertCommittedAdvertiserRegistration(
        this.prisma,
        payload.app_metadata?.tad_onboarding_reservation,
        userId,
        advertiser?.id ?? null,
      );
      if (advertiser) {
        resolvedRole = "ADVERTISER";
        entityId = advertiser.id;
        profile = { ...advertiser, role: resolvedRole };
      } else {
        // Never create a replacement profile for an already classified or
        // entity-bound identity whose business row is missing.
        if (
          (currentMeta?.role !== undefined && currentMeta.role !== "GUEST") ||
          currentMeta?.entityId != null
        ) {
          throw new ForbiddenException(
            "Identity requires individual reconciliation",
          );
        }
        if (!dto.refresh_token) {
          throw new ForbiddenException(
            "Se requiere renovar la sesión autorizada.",
          );
        }
        // Auto-create advertiser record for new users - they'll complete onboarding
        const newAdvertiser = await this.prisma.advertiser.create({
          data: {
            email,
            companyName: payload?.name || email.split("@")[0],
            contactName: payload?.name || email.split("@")[0],
            status: "PENDING_ONBOARDING",
          },
        });
        resolvedRole = "ADVERTISER";
        entityId = newAdvertiser.id;
        profile = { ...newAdvertiser, role: resolvedRole };
        this.logger.log(
          `✅ Auto-created advertiser for new OAuth user: ${email} (ID: ${newAdvertiser.id})`,
        );
      }
    }

    if (!resolvedRole || !profile) {
      this.logger.warn(
        `🚫 OAuth user has no matching ${dto.intended_role} account: ${email}`,
      );
      throw new ForbiddenException(
        `Tu cuenta de Google (${email}) no está autorizada para acceder al portal ${dto.intended_role}. Contacta al administrador.`,
      );
    }

    assertCompatibleSessionRole(currentMeta, resolvedRole, entityId);

    const claimsChanged =
      payload?.app_metadata?.role !== resolvedRole ||
      payload?.app_metadata?.entityId !== entityId;
    const authorization = {
      subject: userId,
      role: resolvedRole,
      entityId,
      advertiserCorrelation: payload.app_metadata?.tad_onboarding_reservation,
    };
    const accessMatches = matchesVerifiedBusinessAccess(
      dto.access_token,
      data.user,
      authorization,
    );
    if ((claimsChanged || !accessMatches) && !dto.refresh_token) {
      throw new ForbiddenException("Se requiere renovar la sesión autorizada.");
    }
    if (claimsChanged) {
      const { error: updateError } = await this.supabaseService
        .getClient()
        .auth.admin.updateUserById(userId, {
          app_metadata: { role: resolvedRole, entityId },
        });
      if (updateError) {
        this.logger.error(
          `Failed to set OAuth authorization claims for ${email}`,
        );
        throw new ForbiddenException(
          "No se pudo establecer una sesión autorizada.",
        );
      }
    }

    // A caller-supplied refresh token is not evidence of session ownership.
    // If provided, rotate once and verify the resulting credential pair.
    // If absent, only return an already verified, role-bearing access token.
    let accessToken = dto.access_token;
    let refreshToken = "";
    if (dto.refresh_token) {
      const renewed = await renewVerifiedBusinessSession(
        { createIsolatedAnonClient: () => anonClient },
        dto.access_token,
        dto.refresh_token,
        authorization,
      );
      if (renewed.kind !== "verified") {
        throw new ForbiddenException(
          "No se pudo renovar la sesión autorizada.",
        );
      }
      accessToken = renewed.accessToken;
      refreshToken = renewed.refreshToken;
    } else if (!accessMatches) {
      throw new ForbiddenException(
        "No se pudo establecer una sesión autorizada.",
      );
    }

    await assertCommittedAdvertiserRegistration(
      this.prisma,
      authorization.advertiserCorrelation,
      userId,
      resolvedRole === "ADVERTISER" ? entityId : null,
    );

    this.logger.log(
      `✅ OAuth exchange success: ${email} → ${resolvedRole} | Entity: ${entityId || "N/A"}`,
    );

    const needsOnboarding =
      dto.intended_role === OAuthPortalRole.ADVERTISER &&
      profile?.status === "PENDING_ONBOARDING";

    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      user: {
        id: userId,
        email,
        role: resolvedRole,
        entityId,
        name: profile.fullName || profile.contactName || profile.name || email,
      },
      needsOnboarding,
    };
  }

  /**
   * Bootstrap: sync users from Prisma DB into Supabase Auth.
   * This fixes the root cause: users existed in Prisma but NOT in Supabase Auth,
   * causing signInWithPassword() to always fail with "invalid_credentials".
   *
   * Protected by BOOTSTRAP_SECRET env var to prevent abuse.
   */
  private async assertCurrentMaintenanceIdentity(
    selected: MaintenanceIdentity,
    email: string,
    target: { role: string; entityId: string },
  ): Promise<void> {
    assertMaintenanceMetadata(selected, target);
    const { data, error } = await this.supabaseService
      .getClient()
      .auth.admin.getUserById(selected.id);
    const current = data?.user;
    if (
      error ||
      !current ||
      current.id !== selected.id ||
      current.email?.toLowerCase() !== email.toLowerCase()
    ) {
      throw new ForbiddenException(
        "Identity requires individual reconciliation",
      );
    }
    assertMaintenanceMetadata(current, target);
  }

  async syncUsersToSupabaseAuth(
    bootstrapSecret: string,
  ): Promise<{ synced: number; errors: string[] }> {
    // Public legacy maintenance routes are disabled unless an operator explicitly
    // enables them. The shared secret alone must not expose Auth admin actions.
    if (process.env.BOOTSTRAP_MAINTENANCE_ENABLED !== "true") {
      throw new ForbiddenException("Bootstrap maintenance is disabled");
    }
    const expectedSecret = process.env.BOOTSTRAP_SECRET;
    if (!expectedSecret || bootstrapSecret !== expectedSecret) {
      throw new ForbiddenException("Invalid bootstrap secret");
    }

    const serviceClient = this.supabaseService.getClient();
    if (!serviceClient) {
      throw new Error("Supabase service client not available");
    }

    // Legacy shared bootstrap password is intentionally not used.
    const errors: string[] = [];
    let synced = 0;

    // 1. Get all users from Prisma
    const [admins, advertisers, drivers] = await Promise.all([
      this.prisma.user.findMany({
        select: { id: true, email: true, role: true },
      }),
      this.prisma.advertiser.findMany({ select: { id: true, email: true } }),
      this.prisma.driver.findMany({ select: { id: true, phone: true } }),
    ]);

    this.logger.log(
      `🔄 Sync: ${admins.length} admins, ${advertisers.length} advertisers, ${drivers.length} drivers`,
    );

    // Fetch all Auth identities once, paging through the complete result set.
    // A partial listing must never be treated as proof that a user is absent.
    const authUsers: MaintenanceIdentity[] = [];
    const pageSize = 1000;
    for (let page = 1; ; page++) {
      const { data, error } = await serviceClient.auth.admin.listUsers({
        page,
        perPage: pageSize,
      });
      if (error) {
        throw new Error(
          `Failed to list Auth users on page ${page}: ${error.message}`,
        );
      }
      const batch = data?.users ?? [];
      authUsers.push(...batch);
      if (batch.length < pageSize) break;
    }
    const authUsersByEmail = new Map(
      authUsers
        .filter((user) => user.email)
        .map((user) => [user.email!.toLowerCase(), user]),
    );

    // Only update existing identities. Creating accounts with a shared bootstrap
    // password gives multiple users the same credential and is not safe.
    const upsertUser = async (
      email: string,
      appMeta: { role: string; entityId: string },
    ) => {
      try {
        const existing = authUsersByEmail.get(email.toLowerCase());
        if (!existing) {
          errors.push(
            `${email}: Auth identity missing; requires individual provisioning`,
          );
          return;
        }
        await this.assertCurrentMaintenanceIdentity(existing, email, appMeta);
        const { error: updateError } =
          await serviceClient.auth.admin.updateUserById(existing.id, {
            app_metadata: appMeta,
          });
        if (updateError) {
          throw new Error(
            `Failed to update Auth metadata: ${updateError.message}`,
          );
        }
        synced++;
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        errors.push(`${email}: ${message}`);
        this.logger.warn(`Exception syncing ${email}: ${message}`);
      }
    };

    // 2. Sync admins
    for (const admin of admins) {
      if (!admin.email) continue;
      await upsertUser(admin.email, {
        role: admin.role || "ADMIN",
        entityId: admin.id,
      });
    }

    // 3. Sync advertisers
    for (const adv of advertisers) {
      if (!adv.email) continue;
      await upsertUser(adv.email, {
        role: "ADVERTISER",
        entityId: adv.id,
      });
    }

    // 4. Sync drivers (use phone@tad.driver as email proxy)
    for (const driver of drivers) {
      const driverEmail = `${driver.phone}@tad.driver`;
      await upsertUser(driverEmail, {
        role: "DRIVER",
        entityId: driver.id,
      });
    }

    this.logger.log(
      `✅ Auth sync complete: ${synced} users synced, ${errors.length} errors`,
    );
    return { synced, errors };
  }

  /**
   * Confirm a user by email (admin API).
   * Used to fix users created via public signup that are stuck in unconfirmed state.
   */
  async confirmUserByEmail(
    email: string,
    bootstrapSecret: string,
  ): Promise<{ confirmed: boolean }> {
    // Public legacy maintenance routes are disabled unless an operator explicitly
    // enables them. The shared secret alone must not expose Auth admin actions.
    if (process.env.BOOTSTRAP_MAINTENANCE_ENABLED !== "true") {
      throw new ForbiddenException("Bootstrap maintenance is disabled");
    }
    const expectedSecret = process.env.BOOTSTRAP_SECRET;
    if (!expectedSecret || bootstrapSecret !== expectedSecret) {
      throw new ForbiddenException("Invalid bootstrap secret");
    }

    // This maintenance action is admin-only: never elevate an arbitrary Auth user.
    const admin = await this.prisma.user.findUnique({ where: { email } });
    if (!admin || admin.role !== "ADMIN") {
      throw new ForbiddenException(
        "Bootstrap confirmation is restricted to administrators",
      );
    }

    const serviceClient = this.supabaseService.getClient();
    // listUsers is paginated: a single page cannot establish user absence.
    // Stop on the first match, but fail closed if any page cannot be fetched.
    let user: MaintenanceIdentity | undefined;
    const pageSize = 1000;
    for (let page = 1; ; page++) {
      const { data, error: listError } =
        await serviceClient.auth.admin.listUsers({ page, perPage: pageSize });
      if (listError) {
        throw new Error(
          `Failed to list users on page ${page}: ${listError.message}`,
        );
      }
      const batch = data?.users ?? [];
      user = batch.find(
        (candidate) => candidate.email?.toLowerCase() === email.toLowerCase(),
      );
      if (user || batch.length < pageSize) break;
    }
    if (!user) {
      throw new NotFoundException("User not found in Supabase Auth");
    }

    await this.assertCurrentMaintenanceIdentity(user, email, {
      role: "ADMIN",
      entityId: admin.id,
    });

    // Confirm the user without resetting or changing their password
    const { error: updateError } =
      await serviceClient.auth.admin.updateUserById(user.id, {
        email_confirm: true,
        app_metadata: { role: "ADMIN", entityId: admin.id },
      });

    if (updateError) {
      throw new Error(`Failed to confirm user: ${updateError.message}`);
    }

    this.logger.log(`✅ Confirmed user: ${email} (id=${user.id})`);
    return { confirmed: true };
  }

  async generatePairingToken(driverId: string) {
    const payload = { sub: driverId, type: "pairing" };
    return {
      token: this.jwtService.sign(payload, { expiresIn: "5m" }),
      expiresIn: 300,
    };
  }

  async registerDriver(data: {
    name: string;
    phone: string;
    password: string;
    vehicleModel?: string;
    licensePlate?: string;
  }) {
    // Validate at the service boundary; the public controller uses a plain object DTO.
    if (
      typeof data.name !== "string" ||
      !data.name.trim() ||
      typeof data.phone !== "string" ||
      !data.phone.trim() ||
      typeof data.password !== "string" ||
      data.password.length < 8
    ) {
      throw new BadRequestException(
        "Nombre, teléfono y contraseña de al menos 8 caracteres son obligatorios.",
      );
    }
    const existingDriver = await this.prisma.driver.findUnique({
      where: { phone: data.phone },
    });
    if (existingDriver) {
      throw new HttpException(
        "Ya existe un chofer con ese teléfono",
        HttpStatus.CONFLICT,
      );
    }

    let hashedPassword: string;
    try {
      hashedPassword = await bcrypt.hash(data.password, BCRYPT_ROUNDS);
    } catch (err) {
      this.logger.error("bcrypt.hash failed", err);
      throw new HttpException(
        "Error procesando la contraseña. Intente nuevamente.",
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    let driver;
    try {
      driver = await this.prisma.driver.create({
        data: {
          fullName: data.name,
          phone: data.phone,
          taxiPlate: data.vehicleModel || null,
          licensePlate: data.licensePlate || null,
          password: hashedPassword,
          status: BUSINESS_RULES.STATUS.DRIVER.INITIAL,
          subscriptionPaid: false,
          contractAccepted: false,
          onboardingStatus: BUSINESS_RULES.STATUS.DRIVER.ONBOARDING.TOS_PENDING,
        },
      });
    } catch (err) {
      // Log completo para diagnóstico; el filtro Prisma mapeará P2002/P2003/P2025
      this.logger.error("prisma.driver.create failed", err);
      throw err;
    }

    // Registration does not create a Supabase Auth session. Never issue a local
    // JWT that JwtStrategy will subsequently reject via Supabase getUser().
    return {
      success: true,
      message: "Registro completado. Inicia sesión para continuar.",
      driverId: driver.id,
    };
  }
}
