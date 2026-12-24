import { ExecutionContext, UnauthorizedException } from "@nestjs/common";
import * as jwt from "jsonwebtoken";
import type { Request } from "express";
import { AuthService } from "./auth.service";
import { OAuthPortalRole } from "./dto/oauth-exchange.dto";
import { SupabaseAuthGuard } from "./guards/supabase-auth.guard";
import { JwtStrategy } from "./strategies/jwt.strategy";

describe("AUTH-006 pending driver registration authorization boundary", () => {
  const key = "synthetic-auth006-signing-key-not-production";
  const metadata = {
    role: "GUEST",
    tad_driver_registration: "a".repeat(64),
  };

  function fixture() {
    const user = {
      id: "fixture-pending-driver",
      email: "pending@example.invalid",
      app_metadata: metadata,
    };
    const getUser = jest.fn().mockResolvedValue({
      data: { user },
      error: null,
    });
    const signInWithPassword = jest.fn().mockResolvedValue({
      data: {
        user,
        session: {
          access_token: "fixture-access",
          refresh_token: "fixture-refresh",
        },
      },
      error: null,
    });
    const updateUserById = jest.fn().mockResolvedValue({ error: null });
    const client = {
      auth: { getUser, signInWithPassword, admin: { updateUserById } },
    };
    const supabase = {
      getAnonClient: jest.fn(() => client),
      createIsolatedAnonClient: jest.fn(() => client),
      getClient: jest.fn(() => client),
    };
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ role: "ADMIN" }) },
      advertiser: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
      driver: {
        findUnique: jest.fn().mockResolvedValue({ id: "fixture-driver" }),
      },
    };
    const service = Object.create(AuthService.prototype) as AuthService;
    Object.assign(service, {
      prisma,
      supabaseService: supabase,
      logger: {
        log: jest.fn(),
        debug: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      },
    });
    const reflector = { getAllAndOverride: jest.fn() };
    const guard = new SupabaseAuthGuard(
      reflector as never,
      supabase as never,
      { get: () => key } as never,
      {} as never,
      prisma as never,
    );
    const strategy = Object.create(JwtStrategy.prototype) as JwtStrategy;
    Object.assign(strategy, { supabaseService: supabase });
    function contextFor(token: string, isPublic = false) {
      reflector.getAllAndOverride.mockReturnValue(isPublic);
      const request = {
        headers: { authorization: "Bearer " + token },
        method: "GET",
        url: "/fixture",
      };
      const context = {
        getHandler: () => function handler() {},
        getClass: () => class Controller {},
        switchToHttp: () => ({ getRequest: () => request }),
      } as unknown as ExecutionContext;
      return { request, context };
    }
    return {
      guard,
      strategy,
      service,
      prisma,
      getUser,
      updateUserById,
      contextFor,
    };
  }

  function token(meta: Record<string, unknown>, secret = key) {
    return jwt.sign(
      {
        sub: "fixture-pending-driver",
        session_id: "fixture-session",
        role: "authenticated",
        app_metadata: meta,
      },
      secret,
      { audience: "authenticated", expiresIn: "5m" },
    );
  }

  it.each(["GUEST", "DRIVER", "ADMIN", "ADVERTISER"])(
    "denies a marked locally signed session even if role is %s",
    async (role) => {
      const f = fixture();
      const session = f.contextFor(token({ ...metadata, role }));
      await expect(f.guard.canActivate(session.context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(session.request).not.toHaveProperty("user");
      expect(session.request).not.toHaveProperty("supabaseSessionVerified");
      expect(f.getUser).not.toHaveBeenCalled();
    },
  );

  it("does not attach pending identity on a public route", async () => {
    const f = fixture();
    const session = f.contextFor(token(metadata), true);
    await expect(f.guard.canActivate(session.context)).resolves.toBe(true);
    expect(session.request).not.toHaveProperty("user");
  });

  it("denies current provider marker even if the token does not contain it", async () => {
    const f = fixture();
    const session = f.contextFor(token({ role: "ADMIN" }, "fixture-other-key"));
    await expect(f.guard.canActivate(session.context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(f.getUser).toHaveBeenCalledTimes(1);
    expect(session.request).not.toHaveProperty("user");
  });

  it("denies a marked provider identity in Passport strategy", async () => {
    const f = fixture();
    await expect(
      f.strategy.validate(
        { headers: { authorization: "Bearer fixture-token" } } as Request,
        {},
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("denies email login before inferring a role or updating metadata", async () => {
    const f = fixture();
    await expect(
      f.service.login({
        email: "pending@example.invalid",
        password: "fixture-password",
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(f.prisma.user.findUnique).not.toHaveBeenCalled();
    expect(f.prisma.driver.findUnique).not.toHaveBeenCalled();
    expect(f.updateUserById).not.toHaveBeenCalled();
  });

  it.each([OAuthPortalRole.ADMIN, OAuthPortalRole.ADVERTISER])(
    "denies OAuth role exchange before lookup or creation: %s",
    async (intended_role) => {
      const f = fixture();
      await expect(
        f.service.exchangeOAuth({
          access_token: "fixture-token",
          intended_role,
        }),
      ).rejects.toMatchObject({ status: 403 });
      expect(f.prisma.user.findUnique).not.toHaveBeenCalled();
      expect(f.prisma.advertiser.findUnique).not.toHaveBeenCalled();
      expect(f.prisma.advertiser.create).not.toHaveBeenCalled();
      expect(f.updateUserById).not.toHaveBeenCalled();
    },
  );
});
