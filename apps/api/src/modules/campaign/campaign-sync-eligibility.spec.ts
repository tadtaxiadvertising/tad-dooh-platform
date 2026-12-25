import { CampaignService } from "./campaign.service";
import { SyncService } from "../sync/sync.service";
import { BUSINESS_RULES } from "../../common/constants/business-rules";

describe("Current campaign eligibility after materialized view lookup", () => {
  const now = new Date("2026-12-25T12:00:00Z");
  const before = new Date("2026-12-24T12:00:00Z");
  const after = new Date("2026-12-26T12:00:00Z");

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(now);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function fixture() {
    const base = {
      name: "Fixture",
      advertiser: "Fixture advertiser",
      status: "ACTIVE",
      active: true,
      targetAll: true,
      startDate: before,
      endDate: after,
      updatedAt: before,
      priority: 1,
      media: [],
      videos: [],
    };
    const rows = [
      { id: "eligible" },
      { id: "paused", active: false },
      { id: "unapproved", status: "PENDING_PAYMENT" },
      { id: "future", startDate: after },
      { id: "expired", endDate: before },
    ].map((change) => ({
      ...base,
      ...change,
      mediaAssets: [
        {
          id: change.id + "-asset",
          filename: change.id + ".mp4",
          url: "https://media.example.invalid/" + change.id + ".mp4",
          checksum: change.id,
        },
      ],
    }));
    const findMany = jest.fn(async ({ where }) =>
      rows.filter(
        (row) =>
          (!where.id || where.id.in.includes(row.id)) &&
          (where.status === undefined || where.status === row.status) &&
          (where.active === undefined || where.active === row.active) &&
          (!where.startDate || row.startDate <= where.startDate.lte) &&
          (!where.endDate || row.endDate >= where.endDate.gte),
      ),
    );
    const device = {
      id: "fixture-device",
      deviceId: "TAD-FIXTURE",
      city: "Santiago",
      status: BUSINESS_RULES.STATUS.DEVICE.ACTIVE,
      driverId: "fixture-driver",
      driver: {
        id: "fixture-driver",
        status: BUSINESS_RULES.STATUS.DRIVER.ACTIVE,
        subscriptionPaid: true,
        subscriptionEnd: after,
      },
    };
    const prisma = {
      device: {
        findFirst: jest.fn().mockResolvedValue(device),
        findUnique: jest.fn().mockResolvedValue(device),
      },
      campaign: { findMany },
      $queryRaw: jest.fn().mockResolvedValue(
        rows.map((row) => ({
          campaign_id: row.id,
        })),
      ),
    };
    const legacy = new CampaignService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const manifest = Object.create(SyncService.prototype) as SyncService;
    Object.assign(manifest, {
      prisma,
      notifications: {},
      JWT_SECRET: "fixture-only-signing-material",
      logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
    });
    return { prisma, findMany, legacy, manifest, rows };
  }

  it.each(["legacy", "manifest"])(
    "does not deliver stale suspended, unpaid or out-of-window content through %s",
    async (route) => {
      const f = fixture();
      const ids =
        route === "legacy"
          ? (
              await f.legacy.getActiveSyncVideos("TAD-FIXTURE")
            ).media_assets.map((asset) => asset.campaignId)
          : (await f.manifest.getDeviceManifest("TAD-FIXTURE")).playlist.map(
              (asset) => asset.campaignId,
            );
      expect(ids).toEqual(["eligible"]);
      expect(f.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: { in: f.rows.map((row) => row.id) },
            status: "ACTIVE",
            active: true,
            startDate: { lte: now },
            endDate: { gte: now },
          }),
        }),
      );
    },
  );

  it("preserves the existing conservative fallback when the view is unavailable", async () => {
    const f = fixture();
    f.prisma.$queryRaw.mockRejectedValueOnce(
      new Error("fixture view unavailable"),
    );
    const result = await f.legacy.getActiveSyncVideos("TAD-FIXTURE");
    expect(result.media_assets.map((asset) => asset.campaignId)).toEqual([
      "eligible",
    ]);
  });

  it("returns an empty current manifest with a renewed offline license when every cached candidate is suspended", async () => {
    const f = fixture();
    f.rows[0].active = false;
    const legacy = await f.legacy.getActiveSyncVideos("TAD-FIXTURE");
    expect(legacy).toEqual({
      version: 0,
      sync_hash: "empty",
      media_assets: [],
    });
    const manifest = await f.manifest.getDeviceManifest("TAD-FIXTURE");
    expect(manifest.playlist).toEqual([]);
    expect(manifest.count).toBe(0);
    expect(manifest.licenseToken).toEqual(expect.any(String));
  });
});
