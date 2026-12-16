import "reflect-metadata";
import { ExecutionContext } from "@nestjs/common";
import { METHOD_METADATA } from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";
import { IS_PUBLIC_KEY } from "../auth/decorators/public.decorator";
import { ROLES_KEY, UserRole } from "../auth/decorators/roles.decorator";
import { RolesGuard } from "../auth/guards/roles.guard";
import { PaymentIntentController } from "./payment-intent.controller";

describe("Payment intent ownership containment (#627)", () => {
  const prototype = PaymentIntentController.prototype;
  const guard = new RolesGuard(new Reflector());
  const routes = Object.getOwnPropertyNames(prototype).filter((name) => {
    const handler = Object.getOwnPropertyDescriptor(prototype, name)?.value;
    return (
      typeof handler === "function" &&
      Reflect.hasMetadata(METHOD_METADATA, handler)
    );
  });

  it("covers every current payment route, including administrative reads", () => {
    expect(routes.sort()).toEqual([
      "createIntent",
      "getEvidence",
      "getIntentByReference",
      "getPendingEvidence",
      "health",
      "reviewEvidence",
      "submitEvidence",
    ]);
  });

  it.each(routes)("keeps %s restricted to ADMIN", (name) => {
    const handler = Object.getOwnPropertyDescriptor(prototype, name)?.value;
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).not.toBe(true);
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([UserRole.ADMIN]);

    const context = (role?: string, entityId = "fixture-entity") =>
      ({
        getHandler: () => handler,
        getClass: () => PaymentIntentController,
        switchToHttp: () => ({
          getRequest: () => ({
            user: role ? { id: "fixture-actor", role, entityId } : undefined,
          }),
        }),
      }) as unknown as ExecutionContext;

    expect(() => guard.canActivate(context())).toThrow();
    expect(() => guard.canActivate(context("GUEST"))).toThrow();
    for (const role of [UserRole.DRIVER, UserRole.ADVERTISER]) {
      for (const entity of ["account-a", "account-b"]) {
        expect(() => guard.canActivate(context(role, entity))).toThrow();
      }
    }
    expect(guard.canActivate(context(UserRole.ADMIN))).toBe(true);
  });
});
