import "reflect-metadata";
import { ConflictException } from "@nestjs/common";
import { UserRole } from "../auth/decorators/roles.decorator";
import { CampaignController } from "./campaign.controller";
import { AdvertisersService } from "../advertisers/advertisers.service";

describe("Commercial history deletion containment", () => {
  function database() {
    const access = jest.fn(() => {
      throw new Error("Unexpected database access");
    });
    return { prisma: new Proxy({}, { get: access }), access };
  }

  it.each([UserRole.ADMIN, UserRole.ADVERTISER])(
    "rejects physical campaign deletion before database access for %s",
    async (role) => {
      const { prisma, access } = database();
      const controller = new CampaignController(
        {} as never,
        prisma as never,
        {} as never,
        {} as never,
      );
      await expect(
        controller.deleteCampaign("campaign-fixture", {
          user: { role, entityId: "advertiser-fixture" },
        } as never),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(access).not.toHaveBeenCalled();
    },
  );

  it.each(["advertiser-fixture", "missing-advertiser", ""])(
    "rejects physical advertiser deletion before database access for %p",
    async (id) => {
      const { prisma, access } = database();
      const service = new AdvertisersService(prisma as never, {} as never);
      await expect(service.remove(id)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(access).not.toHaveBeenCalled();
    },
  );
});
