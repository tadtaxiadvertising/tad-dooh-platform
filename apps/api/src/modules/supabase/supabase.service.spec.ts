import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createClient } from "@supabase/supabase-js";
import { SupabaseService } from "./supabase.service";

jest.mock("@supabase/supabase-js", () => ({
  createClient: jest.fn(),
}));

describe("SupabaseService initialization failures", () => {
  const create = jest.mocked(createClient);
  const config = () =>
    new ConfigService({
      SUPABASE_URL: "https://fixture.invalid",
      SUPABASE_SERVICE_ROLE_KEY: "fixture-private",
      SUPABASE_ANON_KEY: "fixture-public",
    });

  beforeEach(() => {
    create.mockReset();
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([new Error("synthetic initialization failure"), null])(
    "preserves the original fatal initialization failure: %p",
    (failure) => {
      create.mockImplementationOnce(() => {
        throw failure;
      });
      let caught: unknown;
      try {
        new SupabaseService(config());
      } catch (error) {
        caught = error;
      }
      expect(caught).toBe(failure);
      expect(create).toHaveBeenCalledTimes(1);
      expect(Logger.prototype.error).toHaveBeenCalledTimes(1);
    },
  );

  it.each([new Error("synthetic initialization failure"), null])(
    "keeps the public client unavailable after its initialization failure: %p",
    (failure) => {
      const primary = {} as ReturnType<typeof createClient>;
      create.mockReturnValueOnce(primary);
      create.mockImplementationOnce(() => {
        throw failure;
      });
      const service = new SupabaseService(config());
      expect(service.getClient()).toBe(primary);
      expect(service.getAnonClient()).toBeUndefined();
      expect(create).toHaveBeenCalledTimes(2);
      expect(Logger.prototype.error).toHaveBeenCalledTimes(1);
    },
  );
});
