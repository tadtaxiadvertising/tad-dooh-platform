import { Prisma } from "@prisma/client";
import { CampaignService } from "./campaign.service";

describe("Campaign ownership containment", () => {
  const owner = "10000000-0000-4000-8000-000000000001";
  const other = "10000000-0000-4000-8000-000000000002";
  const id = "10000000-0000-4000-8000-000000000003";

  function fixture(initialOwner: string | null = owner) {
    const row = { id, advertiserId: initialOwner, status: "PENDING_PAYMENT" };
    const update = jest.fn(
      async (args: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        if (
          "advertiserId" in args.where &&
          args.where.advertiserId !== row.advertiserId
        ) {
          throw new Prisma.PrismaClientKnownRequestError(
            "fixture no matching row",
            {
              code: "P2025",
              clientVersion: "5.22.0",
            },
          );
        }
        Object.assign(row, args.data);
        return { ...row };
      },
    );
    const service = new CampaignService(
      { campaign: { update } } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const assign = jest
      .spyOn(service, "assignCampaignToDevices")
      .mockResolvedValue({} as never);
    return { row, update, assign, service };
  }

  it.each([owner, null])(
    "rejects transfer or adoption from %p without other changes",
    async (initialOwner) => {
      const f = fixture(initialOwner);
      await expect(
        f.service.updateCampaign(id, {
          advertiser_id: other,
          name: "Changed",
          target_devices: [],
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(f.row).toEqual({
        id,
        advertiserId: initialOwner,
        status: "PENDING_PAYMENT",
      });
      expect(f.assign).not.toHaveBeenCalled();
    },
  );

  it("accepts the existing owner as a write precondition, not a mutation", async () => {
    const f = fixture();
    await expect(
      f.service.updateCampaign(id, {
        advertiser_id: owner,
        name: "Updated",
        target_devices: [],
      }),
    ).resolves.toMatchObject({ advertiserId: owner, name: "Updated" });
    expect(f.update).toHaveBeenCalledWith({
      where: { id, advertiserId: owner },
      data: { name: "Updated" },
    });
    expect(f.assign).toHaveBeenCalledWith(id, []);
  });

  it("preserves an edit that omits ownership", async () => {
    const f = fixture();
    await f.service.updateCampaign(id, { name: "Updated", target_devices: [] });
    expect(f.update).toHaveBeenCalledWith({
      where: { id },
      data: { name: "Updated" },
    });
    expect(f.row.advertiserId).toBe(owner);
    expect(f.assign).toHaveBeenCalledWith(id, []);
  });

  it.each(["", " ", "not-a-uuid", null, 123])(
    "rejects malformed ownership %p before mutation",
    async (value) => {
      const f = fixture();
      await expect(
        f.service.updateCampaign(id, {
          advertiser_id: value,
          name: "Changed",
          target_devices: [],
        } as never),
      ).rejects.toMatchObject({ status: 400 });
      expect(f.update).not.toHaveBeenCalled();
      expect(f.assign).not.toHaveBeenCalled();
    },
  );
});
