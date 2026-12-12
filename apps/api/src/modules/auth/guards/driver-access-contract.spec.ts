import "reflect-metadata";
import { ExecutionContext, ForbiddenException } from "@nestjs/common";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";
import { DriversController } from "../../drivers/drivers.controller";
import { WalletController } from "../../wallet/wallet.controller";
import { IS_PUBLIC_KEY } from "../decorators/public.decorator";
import { ROLES_KEY, UserRole } from "../decorators/roles.decorator";
import { RolesGuard } from "./roles.guard";
import { TenantGuard } from "./tenant.guard";

describe("Driver access contract across session issuers", () => {
  const reflector = new Reflector();
  const rolesGuard = new RolesGuard(reflector);
  const tenantGuard = new TenantGuard();
  const cases = [
    {
      controller: DriversController,
      handler: DriversController.prototype.findOne,
      roles: [UserRole.ADMIN, UserRole.DRIVER],
      tenant: true,
    },
    {
      controller: DriversController,
      handler: DriversController.prototype.getEarnings,
      roles: [UserRole.ADMIN, UserRole.DRIVER],
      tenant: true,
    },
    {
      controller: DriversController,
      handler: DriversController.prototype.acceptAgreement,
      roles: [UserRole.ADMIN, UserRole.DRIVER],
      tenant: true,
    },
    {
      controller: DriversController,
      handler: DriversController.prototype.completeBankSetup,
      roles: [UserRole.ADMIN, UserRole.DRIVER],
      tenant: true,
    },
    {
      controller: DriversController,
      handler: DriversController.prototype.getMyHub,
      roles: [UserRole.DRIVER],
      tenant: false,
    },
    {
      controller: DriversController,
      handler: DriversController.prototype.getMyTransactions,
      roles: [UserRole.DRIVER],
      tenant: false,
    },
    {
      controller: DriversController,
      handler: DriversController.prototype.updateSubscription,
      roles: [UserRole.ADMIN],
      tenant: false,
    },
    {
      controller: DriversController,
      handler: DriversController.prototype.assignDevice,
      roles: [UserRole.ADMIN],
      tenant: false,
    },
    {
      controller: DriversController,
      handler: DriversController.prototype.unlinkDevice,
      roles: [UserRole.ADMIN],
      tenant: false,
    },
    {
      controller: WalletController,
      handler: WalletController.prototype.getBalance,
      roles: [UserRole.DRIVER],
      tenant: false,
    },
    {
      controller: WalletController,
      handler: WalletController.prototype.withdraw,
      roles: [UserRole.DRIVER],
      tenant: false,
    },
    {
      controller: WalletController,
      handler: WalletController.prototype.updateBank,
      roles: [UserRole.DRIVER],
      tenant: false,
    },
    {
      controller: WalletController,
      handler: WalletController.prototype.confirmWithdrawal,
      roles: [UserRole.ADMIN],
      tenant: false,
    },
    {
      controller: WalletController,
      handler: WalletController.prototype.rejectWithdrawal,
      roles: [UserRole.ADMIN],
      tenant: false,
    },
  ];

  it.each(cases)(
    "preserves role and tenant boundaries for $handler.name",
    ({ controller, handler, roles, tenant }) => {
      const targets = [handler, controller];
      const isPublic = reflector.getAllAndOverride(IS_PUBLIC_KEY, targets);
      expect(isPublic).not.toBe(true);
      expect(reflector.getAllAndOverride(ROLES_KEY, targets)).toEqual(roles);
      const guards = Reflect.getMetadata(GUARDS_METADATA, handler) || [];
      expect(guards.includes(TenantGuard)).toBe(tenant);

      for (const role of Object.values(UserRole)) {
        const request = {
          user: { role, entityId: "fixture-owner" },
          params: { id: "fixture-owner" },
        };
        const context = {
          getHandler: () => handler,
          getClass: () => controller,
          switchToHttp: () => ({ getRequest: () => request }),
        } as unknown as ExecutionContext;
        if (roles.includes(role)) {
          expect(rolesGuard.canActivate(context)).toBe(true);
          if (tenant) expect(tenantGuard.canActivate(context)).toBe(true);
        } else {
          expect(() => rolesGuard.canActivate(context)).toThrow(
            ForbiddenException,
          );
        }
      }
    },
  );
});
