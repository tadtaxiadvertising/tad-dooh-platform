import { ExecutionContext, UnauthorizedException } from "@nestjs/common";
import * as jwt from "jsonwebtoken";
import { SupabaseAuthGuard } from "./guards/supabase-auth.guard";
import { JwtStrategy } from "./strategies/jwt.strategy";
import { AuthService } from "./auth.service";
import { OAuthPortalRole } from "./dto/oauth-exchange.dto";

describe("AUTH-010 current committed driver authorization", () => {
  const authUserId = "10000000-0000-4000-8000-000000000010";
  const driverId = "10000000-0000-4000-8000-000000000011";
  const correlation = "b".repeat(64);
  const key = "synthetic-auth010-fixture-signing-key";

  function fixture() {
    const meta = {
      role: "DRIVER",
      entityId: driverId,
      tad_driver_activation: correlation,
    };
    const user = {
      id: authUserId,
      email: "driver@example.invalid",
      app_metadata: meta,
    };
    const driver = { id: driverId, authUserId, status: "PENDIENTE_PAGO" };
    const receipt = {
      driverId: "public-driver-onboarding:single-use:v1",
      path: "/onboarding/driver",
      method: "POST",
      isLocked: false,
      response: JSON.stringify({
        state: "SESSION_READY",
        authUserId,
        driverId,
      }),
    };
    const getUser = jest
      .fn()
      .mockResolvedValue({ data: { user }, error: null });
    const signInWithPassword = jest.fn().mockResolvedValue({
      data: {
        user,
        session: { access_token: "fixture", refresh_token: "fixture" },
      },
      error: null,
    });
    const updateUserById = jest.fn();
    const client = {
      auth: { getUser, signInWithPassword, admin: { updateUserById } },
    };
    const supabase = {
      getAnonClient: () => client,
      createIsolatedAnonClient: () => client,
      getClient: () => client,
    };
    const prisma = {
      driver: { findUnique: jest.fn().mockResolvedValue(driver) },
      idempotencyKey: { findUnique: jest.fn().mockResolvedValue(receipt) },
      user: { findUnique: jest.fn() },
      advertiser: { findUnique: jest.fn(), create: jest.fn() },
    };
    const reflector = { getAllAndOverride: jest.fn().mockReturnValue(false) };
    const guard = new SupabaseAuthGuard(
      reflector as never,
      supabase as never,
      { get: () => key } as never,
      {} as never,
      prisma as never,
    );
    const strategy = Object.create(JwtStrategy.prototype) as JwtStrategy;
    Object.assign(strategy, { supabaseService: supabase, prisma });
    const service = Object.create(AuthService.prototype) as AuthService;
    Object.assign(service, {
      supabaseService: supabase,
      prisma,
      logger: {
        log: jest.fn(),
        debug: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      },
    });
    function token(metadata: Record<string, unknown> = meta) {
      return jwt.sign(
        {
          sub: authUserId,
          role: "authenticated",
          session_id: "fixture-session",
          app_metadata: metadata,
        },
        key,
        { audience: "authenticated", expiresIn: "5m" },
      );
    }
    function request(access = token()) {
      return {
        headers: { authorization: "Bearer " + access },
        method: "GET",
        url: "/fixture",
      };
    }
    async function check(access = token(), isPublic = false) {
      reflector.getAllAndOverride.mockReturnValue(isPublic);
      const req = request(access);
      const context = {
        getHandler: () => function handler() {},
        getClass: () => class Controller {},
        switchToHttp: () => ({ getRequest: () => req }),
      } as unknown as ExecutionContext;
      await guard.canActivate(context);
      return req;
    }
    return {
      meta,
      user,
      driver,
      receipt,
      prisma,
      getUser,
      updateUserById,
      token,
      check,
      strategy,
      request,
      service,
    };
  }

  it("requires fresh provider and exact receipt even for an identical signed token", async () => {
    const f = fixture();
    const token = f.token();
    expect(await f.check(token)).toMatchObject({
      user: { id: authUserId, role: "DRIVER", entityId: driverId },
      supabaseSessionVerified: true,
    });
    expect(await f.check(token)).toHaveProperty("user");
    expect(f.getUser).toHaveBeenCalledTimes(2);
    expect(f.prisma.idempotencyKey.findUnique).toHaveBeenCalledTimes(2);
    f.prisma.idempotencyKey.findUnique.mockResolvedValueOnce(null);
    await expect(f.check(token)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it.each(["CLAIMS_PENDING", "CLAIMS_UPDATE_UNKNOWN", "CLAIMS_STAGED"])(
    "denies noncommitted receipt state %s",
    async (state) => {
      const f = fixture();
      f.prisma.idempotencyKey.findUnique.mockResolvedValue({
        ...f.receipt,
        response: JSON.stringify({ state, authUserId, driverId }),
      });
      await expect(f.check()).rejects.toBeInstanceOf(UnauthorizedException);
    },
  );

  it.each([{ isLocked: true }, { path: "/other" }, { response: "invalid" }])(
    "denies inconsistent receipts: %p",
    async (change) => {
      const f = fixture();
      f.prisma.idempotencyKey.findUnique.mockResolvedValue({
        ...f.receipt,
        ...change,
      });
      await expect(f.check()).rejects.toBeInstanceOf(UnauthorizedException);
    },
  );

  it.each([
    null,
    { authUserId: null },
    { status: "BLOQUEADO" },
    { id: "other-driver" },
  ])("rechecks current durable ownership: %p", async (change) => {
    const f = fixture();
    f.prisma.driver.findUnique.mockResolvedValue(
      change === null ? null : { ...f.driver, ...change },
    );
    await expect(f.check()).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("denies stale token when provider changes activation or role", async () => {
    const f = fixture();
    const token = f.token();
    for (const app_metadata of [
      { ...f.meta, tad_driver_activation: "c".repeat(64) },
      { ...f.meta, role: "ADMIN" },
      { ...f.meta, tad_driver_registration: correlation },
      { role: "DRIVER", entityId: driverId },
    ]) {
      f.getUser.mockResolvedValue({
        data: { user: { ...f.user, app_metadata } },
        error: null,
      });
      await expect(f.check(token)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    }
  });

  it("denies database or provider outage without local fallback", async () => {
    const f = fixture();
    f.prisma.driver.findUnique.mockRejectedValueOnce(
      new Error("fixture outage"),
    );
    await expect(f.check()).rejects.toBeInstanceOf(UnauthorizedException);
    f.getUser.mockRejectedValueOnce(new Error("fixture provider outage"));
    await expect(f.check()).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("does not attach identity on an optional public route with incomplete receipt", async () => {
    const f = fixture();
    f.prisma.idempotencyKey.findUnique.mockResolvedValue(null);
    expect(await f.check(f.token(), true)).not.toHaveProperty("user");
  });

  it("denies a Supabase DRIVER session if both registration markers disappear", async () => {
    const f = fixture();
    const app_metadata = { role: "DRIVER", entityId: driverId };
    f.getUser.mockResolvedValue({
      data: { user: { ...f.user, app_metadata } },
      error: null,
    });
    const token = f.token(app_metadata);
    await expect(f.check(token)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      f.strategy.validate(f.request(token) as never, {}),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(f.prisma.idempotencyKey.findUnique).not.toHaveBeenCalled();
  });

  it("enforces the same receipt and current link in Passport", async () => {
    const f = fixture();
    const request = f.request() as never;
    expect(await f.strategy.validate(request, {})).toMatchObject({
      id: authUserId,
      entityId: driverId,
    });
    f.prisma.idempotencyKey.findUnique.mockResolvedValue(null);
    await expect(f.strategy.validate(request, {})).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it("prevents generic email or OAuth role reassignment of activated registrations", async () => {
    const f = fixture();
    await expect(
      f.service.login({
        email: "driver@example.invalid",
        password: "fixture-password",
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      f.service.exchangeOAuth({
        access_token: f.token(),
        intended_role: OAuthPortalRole.ADVERTISER,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(f.prisma.user.findUnique).not.toHaveBeenCalled();
    expect(f.prisma.advertiser.create).not.toHaveBeenCalled();
    expect(f.updateUserById).not.toHaveBeenCalled();
  });
});
