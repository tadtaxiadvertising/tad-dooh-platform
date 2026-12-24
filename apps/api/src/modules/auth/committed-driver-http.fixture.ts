import * as jwt from "jsonwebtoken";

/** Test-only provider and committed ownership evidence for HTTP RBAC tests. */
export function committedDriverHttpFixture(secret: string, subject: string) {
  const driverId = "driver-fixture-committed";
  const correlation = "d".repeat(64);
  const metadata = {
    role: "DRIVER",
    entityId: driverId,
    tad_driver_activation: correlation,
  };
  const driver = {
    findUnique: jest.fn(async (args: { where: { authUserId: string } }) =>
      args.where.authUserId === subject
        ? { id: driverId, authUserId: subject, status: "PENDIENTE_PAGO" }
        : null,
    ),
  };
  const receipt = {
    findUnique: jest.fn(async (args: { where: { key: string } }) =>
      args.where.key === correlation
        ? {
            driverId: "public-driver-onboarding:single-use:v1",
            path: "/onboarding/driver",
            method: "POST",
            isLocked: false,
            response: JSON.stringify({
              state: "SESSION_READY",
              authUserId: subject,
              driverId,
            }),
          }
        : null,
    ),
  };
  const getUser = jest.fn(async (accessToken: string) => {
    try {
      const claims = jwt.verify(accessToken, secret, {
        algorithms: ["HS256"],
        audience: "authenticated",
      });
      if (
        typeof claims !== "string" &&
        claims.sub === subject &&
        claims.role === "authenticated" &&
        claims.app_metadata?.role === metadata.role &&
        claims.app_metadata?.entityId === metadata.entityId &&
        claims.app_metadata?.tad_driver_activation === correlation
      ) {
        return {
          data: { user: { id: subject, app_metadata: metadata } },
          error: null,
        };
      }
    } catch {
      // Deliberately reject invalid fixture sessions.
    }
    return {
      data: { user: null },
      error: { message: "Synthetic invalid session" },
    };
  });
  return { metadata, driver, receipt, getUser };
}
