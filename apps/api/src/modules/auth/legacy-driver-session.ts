import { SetMetadata, UnauthorizedException } from "@nestjs/common";
import * as jwt from "jsonwebtoken";
import type { PrismaService } from "../prisma/prisma.service";

export const LEGACY_DRIVER_HUB_READ_KEY = "legacy_driver_hub_read";
export const AllowLegacyDriverHubRead = () =>
  SetMetadata(LEGACY_DRIVER_HUB_READ_KEY, true);

/** Verify identity only. Callers must enforce their own operation policy. */
export async function verifyLegacyDriverIdentity(
  token: string,
  secret: string | undefined,
  prisma: Pick<PrismaService, "driver">,
): Promise<{
  role: "DRIVER";
  driverId: string;
  status: string;
}> {
  if (!secret || typeof token !== "string" || !token || token.length > 8192) {
    throw new UnauthorizedException("Sesión de conductor inválida.");
  }

  let claims: jwt.JwtPayload;
  try {
    const decoded = jwt.verify(token, secret, { algorithms: ["HS256"] });
    if (typeof decoded === "string") {
      throw new Error("Invalid session payload");
    }
    claims = decoded;
  } catch {
    throw new UnauthorizedException("Sesión de conductor inválida.");
  }

  if (
    claims.role !== "DRIVER" ||
    claims.app_metadata?.role !== "DRIVER" ||
    typeof claims.sub !== "string" ||
    !claims.sub.trim() ||
    claims.app_metadata?.entityId !== claims.sub ||
    typeof claims.phone !== "string" ||
    !claims.phone.trim() ||
    typeof claims.exp !== "number" ||
    !Number.isFinite(claims.exp) ||
    claims.type !== undefined ||
    claims.purpose !== undefined ||
    claims.session_id !== undefined ||
    claims.aud !== undefined ||
    claims.iss !== undefined
  ) {
    throw new UnauthorizedException("Sesión de conductor inválida.");
  }

  const driver = await prisma.driver.findUnique({
    where: { id: claims.sub },
    select: { id: true, phone: true, status: true },
  });
  if (!driver || driver.id !== claims.sub || driver.phone !== claims.phone) {
    throw new UnauthorizedException("Sesión de conductor inválida.");
  }

  return { role: "DRIVER", driverId: driver.id, status: driver.status };
}
