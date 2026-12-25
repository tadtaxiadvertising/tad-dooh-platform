import { advertiserSafeSelect } from "./advertiser-safe-select";
import { AdvertisersService } from "./advertisers.service";

describe("Advertiser commercial response projection", () => {
  const row = {
    id: "fixture-advertiser",
    companyName: "Fixture company",
    email: "fixture@example.invalid",
    password: "synthetic-credential-sentinel",
  };
  const project = ({
    select,
  }: {
    select: Record<string, unknown>;
  }): Record<string, unknown> => {
    expect(select).toMatchObject(advertiserSafeSelect);
    expect(select).not.toHaveProperty("password");
    return Object.fromEntries(
      Object.entries(row).filter(([key]) => select[key] === true),
    );
  };
  const findMany = jest.fn(async (args) => [project(args)]);
  const findUnique = jest.fn(async (args) => ({
    ...project(args),
    campaigns: [],
  }));
  const create = jest.fn(async (args) => project(args));
  const update = jest.fn(async (args) => project(args));
  const remove = jest.fn(async (args) => project(args));
  const deleteMany = jest.fn(async () => ({ count: 0 }));
  const service = new AdvertisersService(
    {
      advertiser: { findMany, findUnique, create, update, delete: remove },
      campaign: { deleteMany },
    } as never,
    {} as never,
  );

  it.each(["fixture-password", "", null, undefined])(
    "rejects credential fields in commercial updates (%p)",
    async (password) => {
      update.mockClear();
      const payload = { companyName: "Updated company", password };
      const outcome = service.update(
        row.id,
        payload as Parameters<AdvertisersService["update"]>[1],
      );

      await expect(outcome).rejects.toMatchObject({ status: 400 });
      expect(update).not.toHaveBeenCalled();
    },
  );

  it("refuses destructive deletion without touching either commercial table", async () => {
    await expect(service.remove(row.id)).rejects.toMatchObject({
      status: 409,
      message: "ADVERTISER_DELETE_NOT_ALLOWED",
    });
    expect(deleteMany).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("keeps business fields and excludes the credential from commercial results", async () => {
    const responses = [
      ...(await service.findAll()),
      await service.findOne(row.id),
      await service.getAdminProfile(row.id),
      await service.create({
        companyName: row.companyName,
        contactName: "Fixture contact",
        email: row.email,
      }),
      await service.update(row.id, { companyName: row.companyName }),
    ];
    for (const response of responses) {
      expect(response).toMatchObject({
        id: row.id,
        companyName: row.companyName,
        email: row.email,
      });
      expect(response).not.toHaveProperty("password");
    }
  });
});
