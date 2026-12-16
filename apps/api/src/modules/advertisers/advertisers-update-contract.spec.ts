import "reflect-metadata";
import { ExecutionContext, RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";
import { IS_PUBLIC_KEY } from "../auth/decorators/public.decorator";
import { ROLES_KEY, UserRole } from "../auth/decorators/roles.decorator";
import { RolesGuard } from "../auth/guards/roles.guard";
import { TenantGuard } from "../auth/guards/tenant.guard";
import { AdvertisersController } from "./advertisers.controller";
import { AdvertisersService } from "./advertisers.service";
import { advertiserSafeSelect } from "./advertiser-safe-select";

describe("Advertiser commercial update HTTP contract", () => {
  const id = "advertiser-fixture";
  const data = { companyName: "Updated company" };
  const update = jest.fn();
  const service = new AdvertisersService(
    { advertiser: { update } } as never,
    {} as never,
  );
  const controller = new AdvertisersController(service);
  const roles = new RolesGuard(new Reflector());
  const tenant = new TenantGuard();

  beforeEach(() => {
    jest.clearAllMocks();
    update.mockResolvedValue({ id, ...data });
  });

  describe.each([
    ["update", RequestMethod.PUT],
    ["patch", RequestMethod.PATCH],
  ] as const)("%s route", (method, httpMethod) => {
    const handler = AdvertisersController.prototype[method];

    function context(role?: UserRole, entityId = id) {
      return {
        getHandler: () => handler,
        getClass: () => AdvertisersController,
        switchToHttp: () => ({
          getRequest: () => ({
            user: role ? { role, entityId } : undefined,
            params: { id },
          }),
        }),
      } as unknown as ExecutionContext;
    }

    it("declares the expected protected HTTP route", () => {
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(":id");
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(httpMethod);
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).not.toBe(true);
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([
        UserRole.ADMIN,
        UserRole.ADVERTISER,
      ]);
      expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toContain(
        TenantGuard,
      );
    });

    it("enforces role and tenant boundaries", () => {
      expect(() => roles.canActivate(context())).toThrow();
      expect(() => roles.canActivate(context(UserRole.DRIVER))).toThrow();
      expect(roles.canActivate(context(UserRole.ADMIN))).toBe(true);
      expect(tenant.canActivate(context(UserRole.ADMIN, "other"))).toBe(true);
      expect(roles.canActivate(context(UserRole.ADVERTISER))).toBe(true);
      expect(tenant.canActivate(context(UserRole.ADVERTISER))).toBe(true);
      expect(() =>
        tenant.canActivate(context(UserRole.ADVERTISER, "other")),
      ).toThrow();
    });

    it("uses the same safe commercial update service", async () => {
      const result = await controller[method](id, data);
      expect(result).toEqual({ id, ...data });
      expect(update).toHaveBeenCalledWith({
        where: { id },
        data,
        select: advertiserSafeSelect,
      });
    });

    it("rejects password changes before persistence", async () => {
      const outcome = controller[method](id, {
        ...data,
        password: "synthetic-fixture-password",
      });
      await expect(outcome).rejects.toMatchObject({ status: 400 });
      expect(update).not.toHaveBeenCalled();
    });
  });
});
