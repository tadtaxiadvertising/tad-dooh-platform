import { createClient } from "@supabase/supabase-js";
import { issueDownload } from "../../../../scripts/private-invoice/private-invoice-contract";

describe("Private invoice Storage SDK candidate", () => {
  const origin = "https://storage.example.test";
  const owner = "11111111-1111-4111-8111-111111111111";
  const invoice = "33333333-3333-4333-8333-333333333333";
  const path = owner + "/" + invoice + ".pdf";
  const bucketPath = "/storage/v1/bucket/invoices";
  const signPath = "/storage/v1/object/sign/invoices/" + path;

  function fixture(isPublic = false, signStatus = 200) {
    const calls: string[] = [];
    const transport: typeof fetch = async (input, init) => {
      const url = new URL(
        typeof input === "string" || input instanceof URL ? input : input.url,
      );
      expect(url.origin).toBe(origin);
      calls.push((init?.method || "GET") + " " + url.pathname);
      if (url.pathname === bucketPath) {
        return Response.json({ id: "invoices", public: isPublic });
      }
      if (url.pathname === signPath) {
        expect(JSON.parse(String(init?.body))).toEqual({ expiresIn: 60 });
        return Response.json(
          signStatus === 200
            ? {
                signedURL: "/object/sign/invoices/" + path + "?token=synthetic",
              }
            : { message: "Not found", statusCode: "404" },
          { status: signStatus },
        );
      }
      throw new Error("Unexpected fixture request");
    };
    const client = createClient(origin, "synthetic-fixture-key", {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: { fetch: transport },
    });
    const deps = {
      principal: { role: "ADVERTISER", entityId: owner },
      advertiserId: owner,
      invoiceId: invoice,
      storageOrigin: origin,
      repository: {
        findOwned: async () => ({
          id: invoice,
          advertiserId: owner,
          documentPath: path,
          documentStatus: "READY",
          documentSha256: "a".repeat(64),
        }),
      },
      storage: {
        getBucket: async (id: string) => {
          const { data, error } = await client.storage.getBucket(id);
          if (error) throw error;
          return data;
        },
        sign: async (bucket: string, key: string, ttl: number) => {
          const { data, error } = await client.storage
            .from(bucket)
            .createSignedUrl(key, ttl);
          if (error) throw error;
          return data?.signedUrl;
        },
      },
    };
    return { calls, deps };
  }

  it("uses the SDK to request a scoped 60-second URL", async () => {
    const { calls, deps } = fixture();
    expect(await issueDownload(deps)).toBe(
      origin + signPath + "?token=synthetic",
    );
    expect(calls).toEqual(["GET " + bucketPath, "POST " + signPath]);
  });

  it("never signs a public bucket", async () => {
    const { calls, deps } = fixture(true);
    await expect(issueDownload(deps)).rejects.toThrow(
      "INVOICE_DOCUMENT_UNAVAILABLE",
    );
    expect(calls).toEqual(["GET " + bucketPath]);
  });

  it("normalizes SDK signing errors", async () => {
    const { calls, deps } = fixture(false, 404);
    await expect(issueDownload(deps)).rejects.toThrow(
      "INVOICE_DOCUMENT_UNAVAILABLE",
    );
    expect(calls).toEqual(["GET " + bucketPath, "POST " + signPath]);
  });
});
