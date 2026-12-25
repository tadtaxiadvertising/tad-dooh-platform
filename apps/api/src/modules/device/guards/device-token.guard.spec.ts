import type { ExecutionContext } from "@nestjs/common";
import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import * as jwt from "jsonwebtoken";
import type { PrismaService } from "../../prisma/prisma.service";
import { DeviceTokenGuard } from "./device-token.guard";

describe("DeviceTokenGuard device ownership", () => {
  const signingKey = "device-guard-test-key-not-for-production";
  const findUnique = jest.fn();
  let guard: DeviceTokenGuard;

  beforeEach(() => {
    process.env.JWT_SECRET = signingKey;
    findUnique.mockReset();
    findUnique.mockResolvedValue({ deviceId: "TAD-A", status: "OPERATIVO" });
    guard = new DeviceTokenGuard({
      device: { findUnique },
    } as unknown as PrismaService);
  });

  const contextFor = (overrides: Record<string, unknown> = {}) => {
    const request = {
      body: { deviceId: "TAD-A" },
      query: {},
      params: {},
      ...overrides,
      headers: {
        "x-device-token": jwt.sign(
          { deviceId: "TAD-A", type: "DEVICE_AUTH" },
          signingKey,
          { expiresIn: "5m" },
        ),
        ...(overrides.headers as Record<string, unknown> | undefined),
      },
    };
    return {
      context: {
        switchToHttp: () => ({ getRequest: () => request }),
      } as unknown as ExecutionContext,
      request,
    };
  };

  it.each(["OFFLINE_LICENSE", "KILLSWITCH_GRACE", "pairing", "user_session"])(
    "rejects a signed %s JWT, even for the correct device",
    async (type) => {
      const token = jwt.sign({ deviceId: "TAD-A", type }, signingKey);
      const { context, request } = contextFor({
        headers: { "x-device-token": token },
      });
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(findUnique).not.toHaveBeenCalled();
      expect(request).not.toHaveProperty("authenticatedDeviceId");
    },
  );

  it("rejects an otherwise signed token without an explicit device purpose", async () => {
    const token = jwt.sign({ deviceId: "TAD-A" }, signingKey);
    const { context } = contextFor({
      headers: { "x-device-token": token },
    });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("rejects a device token using an unexpected JWT algorithm", async () => {
    const token = jwt.sign(
      { deviceId: "TAD-A", type: "DEVICE_AUTH" },
      signingKey,
      { algorithm: "HS384" },
    );
    const { context } = contextFor({
      headers: { "x-device-token": token },
    });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("rejects a valid-purpose token with an invalid signature", async () => {
    const token = jwt.sign(
      { deviceId: "TAD-A", type: "DEVICE_AUTH" },
      "wrong-fixture-key",
    );
    const { context } = contextFor({
      headers: { "x-device-token": token },
    });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("rejects an expired device credential", async () => {
    const token = jwt.sign(
      { deviceId: "TAD-A", type: "DEVICE_AUTH" },
      signingKey,
      { expiresIn: -1 },
    );
    const { context } = contextFor({
      headers: { "x-device-token": token },
    });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("rejects a signed DEVICE_AUTH credential without expiration", async () => {
    const token = jwt.sign(
      { deviceId: "TAD-A", type: "DEVICE_AUTH" },
      signingKey,
    );
    const { context, request } = contextFor({
      headers: { "x-device-token": token },
    });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(findUnique).not.toHaveBeenCalled();
    expect(request).not.toHaveProperty("authenticatedDeviceId");
  });

  const futureFractionalExpiry = Math.floor(Date.now() / 1000) + 600.5;
  it.each([0, futureFractionalExpiry, Number.MAX_SAFE_INTEGER + 1])(
    "rejects an invalid expiration claim (%s)",
    async (exp) => {
      const token = jwt.sign(
        { deviceId: "TAD-A", type: "DEVICE_AUTH", exp },
        signingKey,
      );
      const { context, request } = contextFor({
        headers: { "x-device-token": token },
      });
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(findUnique).not.toHaveBeenCalled();
      expect(request).not.toHaveProperty("authenticatedDeviceId");
    },
  );

  it.each([null, 123, {}, [], "   "])(
    "rejects a malformed device identity (%s) before DB access",
    async (deviceId) => {
      const payload = { deviceId, type: "DEVICE_AUTH" };
      const token = jwt.sign(payload, signingKey, { expiresIn: "5m" });
      const { context, request } = contextFor({
        headers: { "x-device-token": token },
        body: {},
      });
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(findUnique).not.toHaveBeenCalled();
      expect(request).not.toHaveProperty("authenticatedDeviceId");
    },
  );

  it("authorizes a device requesting only its own resources", async () => {
    const { context, request } = contextFor();
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(findUnique).toHaveBeenCalledWith({
      where: { deviceId: "TAD-A" },
      select: { deviceId: true, status: true },
    });
    expect(request).toHaveProperty("authenticatedDeviceId", "TAD-A");
  });

  const crossDeviceCases: Array<[Record<string, unknown>, string]> = [
    [{ body: { deviceId: "TAD-B" } }, "POST /device/sync"],
    [{ body: { device_id: "TAD-B" } }, "POST /device/bulk-sync"],
    [{ query: { device_id: "TAD-B" } }, "GET /assets/manifest"],
    [{ headers: { "x-device-id": "TAD-B" } }, "conflicting device header"],
    [{ params: { deviceId: "TAD-B" } }, "path-scoped device"],
  ];

  it.each(crossDeviceCases)(
    "rejects cross-device access (%s, %s)",
    async (override) => {
      const { context } = contextFor(override);
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(findUnique).not.toHaveBeenCalled();
    },
  );

  it("allows the command ACK route's command-id path without treating it as a device", async () => {
    const { context } = contextFor({ params: { id: "command-uuid" } });
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it("rejects deactivated devices even with matching identity", async () => {
    findUnique.mockResolvedValue({ deviceId: "TAD-A", status: "SUSPENDIDO" });
    const { context } = contextFor();
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
