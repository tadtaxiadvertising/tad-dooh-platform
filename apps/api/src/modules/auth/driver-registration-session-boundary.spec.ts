import { ExecutionContext, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import * as jwt from "jsonwebtoken";
import { AuthService } from "./auth.service";
import { DriversService } from "../drivers/drivers.service";
import { DriversController } from "../drivers/drivers.controller";
import { WalletController } from "../wallet/wallet.controller";
import { SupabaseAuthGuard } from "./guards/supabase-auth.guard";

describe("AUTH-002: characterize registered driver session boundary", () => {
  it("reproduces signup and phone login followed by denied onboarding writes", async () => {
    // Synthetic in-memory persistence; real registration, bcrypt, login,
    // JWT signing and global guard. No external Auth or database calls.
    const fixtureKey = "fixture-auth002-local-signing-key-not-production";
    const fixturePassword = "Synthetic-driver-pass-123";
    const fixturePhone = "8095550100";
    let row: Record<string, unknown> | null = null;
    const prisma = {
      driver: {
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          row = { ...data, id: "fixture-driver-auth002", authUserId: null };
          return row;
        }),
        findUnique: jest.fn(
          async ({ where }: { where: { id?: string; phone?: string } }) =>
            row && (where.id === row.id || where.phone === row.phone)
              ? row
              : null,
        ),
      },
      device: { findFirst: jest.fn().mockResolvedValue(null) },
      wallet: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    const config = {
      get: jest.fn((key: string) =>
        key === "SUPABASE_JWT_SECRET" ? fixtureKey : undefined,
      ),
    };
    const getUser = jest.fn().mockResolvedValue({
      data: { user: null },
      error: { message: "fixture: no Supabase identity" },
    });
    const supabase = {
      getAnonClient: jest.fn(() => ({ auth: { getUser } })),
      getClient: jest.fn(),
    };
    const auth = Object.create(AuthService.prototype) as AuthService;
    Object.assign(auth, { prisma, supabaseService: supabase });
    const drivers = new DriversService(
      prisma as never,
      config as never,
      {} as never,
      {} as never,
    );
    const guard = new SupabaseAuthGuard(
      new Reflector(),
      supabase as never,
      config as never,
      {} as never,
      prisma as never,
    );

    const signup = await auth.registerDriver({
      name: "Synthetic Driver",
      phone: fixturePhone,
      password: fixturePassword,
    });
    expect(signup.success).toBe(true);
    expect(signup).not.toHaveProperty("access_token");
    expect(row).toMatchObject({ authUserId: null, contractAccepted: false });
    expect(row).not.toMatchObject({ password: fixturePassword });

    await expect(
      drivers.login(fixturePhone, "wrong-fixture-password"),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    const session = await drivers.login(fixturePhone, fixturePassword);
    expect(session.driverId).toBe(signup.driverId);
    expect(session.contractAccepted).toBe(false);
    expect(jwt.decode(session.access_token)).toMatchObject({
      sub: signup.driverId,
      role: "DRIVER",
    });
    expect(jwt.decode(session.access_token)).not.toHaveProperty("session_id");

    function contextFor(
      handler: Function,
      controller: Function,
      method: string,
    ) {
      const request: {
        headers: { authorization: string };
        method: string;
        user?: unknown;
        supabaseSessionVerified?: boolean;
      } = {
        headers: { authorization: "Bearer " + session.access_token },
        method,
      };
      const context = {
        getHandler: () => handler,
        getClass: () => controller,
        switchToHttp: () => ({ getRequest: () => request }),
      } as unknown as ExecutionContext;
      return { context, request };
    }

    const hub = contextFor(
      DriversController.prototype.getMyHub,
      DriversController,
      "GET",
    );
    await expect(guard.canActivate(hub.context)).resolves.toBe(true);
    expect(hub.request.user).toMatchObject({ entityId: signup.driverId });
    expect(hub.request.supabaseSessionVerified).toBeUndefined();

    // These are observations of the existing safe denial, not a declaration
    // that onboarding works. A future verified session path must pass the
    // intended own-resource journey without relaxing this legacy boundary.
    for (const [handler, controller, method] of [
      [DriversController.prototype.acceptAgreement, DriversController, "POST"],
      [DriversController.prototype.completeBankSetup, DriversController, "POST"],
      [WalletController.prototype.updateBank, WalletController, "PUT"],
    ] as const) {
      const operation = contextFor(handler, controller, method);
      await expect(guard.canActivate(operation.context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(operation.request.user).toBeUndefined();
    }
    expect(getUser).not.toHaveBeenCalled();
    expect(supabase.getClient).not.toHaveBeenCalled();
  });
});
