import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertReceiptBytesMatch,
  measureReceiptBytes,
} from "./receipt-byte-integrity";
import {
  assertReceiptEvidenceBindingMatches,
  createReceiptObjectIdentity,
  type ReceiptEvidenceBinding,
} from "./receipt-evidence-binding";

const original = Buffer.from("synthetic receipt A");
const replacement = Buffer.from("synthetic receipt B");
const maxBytes = 1024;

async function* chunks(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  yield bytes;
}

// Local rehearsal only: trusted fixture records and actor IDs stand in for
// real authorization. The file system is not a Supabase Storage emulator.
describe("Receipt create-only storage contract (local fixture)", () => {
  let root: string;
  let binding: ReceiptEvidenceBinding;
  let reads: number;
  let writes: number;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "tad-receipt-fixture-"));
    await mkdir(join(root, "receipts"));
    binding = {
      paymentIntentId: "fixture-intent-a",
      evidenceId: "fixture-evidence-a",
      submittedAt: "2026-12-16T12:00:00.001Z",
      object: createReceiptObjectIdentity(),
      digest: await measureReceiptBytes(chunks(original), maxBytes),
    };
    reads = 0;
    writes = 0;
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function authorize(actor: string | undefined, intentId: string): void {
    if (actor !== "fixture-actor-a" || intentId !== binding.paymentIntentId) {
      throw new Error("RECEIPT_ACCESS_DENIED");
    }
  }

  async function create(
    actor: string | undefined,
    trusted: ReceiptEvidenceBinding,
    bytes: Buffer,
  ): Promise<void> {
    authorize(actor, trusted.paymentIntentId);
    assertReceiptEvidenceBindingMatches(trusted, trusted);
    const digest = await measureReceiptBytes(chunks(bytes), maxBytes);
    assertReceiptBytesMatch(digest, trusted.digest);
    writes += 1;
    await writeFile(join(root, trusted.object.key), bytes, { flag: "wx" });
  }

  async function read(
    actor: string | undefined,
    trusted: ReceiptEvidenceBinding,
    reviewed: ReceiptEvidenceBinding,
  ): Promise<Buffer> {
    authorize(actor, trusted.paymentIntentId);
    assertReceiptEvidenceBindingMatches(trusted, reviewed);
    reads += 1;
    // Bounded synthetic bytes only. Production requires a streaming adapter.
    const bytes = await readFile(join(root, trusted.object.key));
    const digest = await measureReceiptBytes(chunks(bytes), maxBytes);
    assertReceiptBytesMatch(digest, trusted.digest);
    return bytes;
  }

  it("allows one concurrent creator and preserves the exact original bytes", async () => {
    const results = await Promise.allSettled([
      create("fixture-actor-a", binding, original),
      create("fixture-actor-a", binding, original),
    ]);
    const accepted = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");

    expect(accepted).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ reason: { code: "EEXIST" } });
    const stored = await read("fixture-actor-a", binding, binding);
    expect(stored).toEqual(original);
  });

  it("refuses replacement even with another valid digest and version", async () => {
    await create("fixture-actor-a", binding, original);
    const next = {
      ...binding,
      submittedAt: "2026-12-16T12:00:00.002Z",
      digest: await measureReceiptBytes(chunks(replacement), maxBytes),
    };
    const outcome = create("fixture-actor-a", next, replacement);
    await expect(outcome).rejects.toMatchObject({ code: "EEXIST" });
    const stored = await read("fixture-actor-a", binding, binding);
    expect(stored).toEqual(original);
  });

  it.each(["fixture-actor-b", undefined])(
    "denies untrusted actors (%s) before file access",
    async (actor) => {
      const upload = create(actor, binding, original);
      await expect(upload).rejects.toThrow("RECEIPT_ACCESS_DENIED");
      const download = read(actor, binding, binding);
      await expect(download).rejects.toThrow("RECEIPT_ACCESS_DENIED");
      expect(writes).toBe(0);
      expect(reads).toBe(0);
    },
  );

  it("denies another intent before file access", async () => {
    const other = { ...binding, paymentIntentId: "fixture-intent-b" };
    const upload = create("fixture-actor-a", other, original);
    await expect(upload).rejects.toThrow("RECEIPT_ACCESS_DENIED");
    const download = read("fixture-actor-a", other, other);
    await expect(download).rejects.toThrow("RECEIPT_ACCESS_DENIED");
    expect(writes).toBe(0);
    expect(reads).toBe(0);
  });

  it("denies a stale reviewed version before reading bytes", async () => {
    await create("fixture-actor-a", binding, original);
    const stale = { ...binding, submittedAt: "2026-12-16T12:00:00.000Z" };
    const outcome = read("fixture-actor-a", binding, stale);
    await expect(outcome).rejects.toThrow("RECEIPT_EVIDENCE_BINDING_CONFLICT");
    expect(reads).toBe(0);
  });

  it("rejects a digest mismatch before creating an object", async () => {
    const outcome = create("fixture-actor-a", binding, replacement);
    await expect(outcome).rejects.toThrow("RECEIPT_BYTE_MISMATCH");
    expect(writes).toBe(0);
  });

  it("detects storage tampering even when object identity is unchanged", async () => {
    await create("fixture-actor-a", binding, original);
    // Deliberately bypass the create-only contract in the disposable fixture.
    await writeFile(join(root, binding.object.key), replacement);
    const outcome = read("fixture-actor-a", binding, binding);
    await expect(outcome).rejects.toThrow("RECEIPT_BYTE_MISMATCH");
  });

  it("uses a new object for a new evidence version", async () => {
    await create("fixture-actor-a", binding, original);
    const next = {
      ...binding,
      object: createReceiptObjectIdentity(),
      submittedAt: "2026-12-16T12:00:00.002Z",
      digest: await measureReceiptBytes(chunks(replacement), maxBytes),
    };
    await create("fixture-actor-a", next, replacement);
    const current = await read("fixture-actor-a", next, next);
    const previous = await read("fixture-actor-a", binding, binding);
    expect(current).toEqual(replacement);
    expect(previous).toEqual(original);
  });

  // Recovery is deliberately sequential in this fixture. The trusted
  // reservation survives the simulated failed call; no provider is contacted.
  describe("unknown upload and persistence outcomes", () => {
    const committed = new Map<string, ReceiptEvidenceBinding>();

    beforeEach(() => {
      committed.clear();
    });

    async function reconcile(
      actor: string | undefined,
      reservation: ReceiptEvidenceBinding,
    ): Promise<"MISSING" | "VERIFIED_UNBOUND" | "COMMITTED"> {
      authorize(actor, reservation.paymentIntentId);
      assertReceiptEvidenceBindingMatches(reservation, reservation);
      const existing = committed.get(reservation.evidenceId);
      if (existing) {
        assertReceiptEvidenceBindingMatches(existing, reservation);
      }

      try {
        await read(actor, reservation, reservation);
      } catch (error) {
        if (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "ENOENT" &&
          !existing
        ) {
          return "MISSING";
        }
        throw error;
      }
      return existing ? "COMMITTED" : "VERIFIED_UNBOUND";
    }

    async function persist(
      reservation: ReceiptEvidenceBinding,
      failure: "BEFORE_COMMIT" | "AFTER_COMMIT" | "NONE",
    ): Promise<void> {
      if (failure === "BEFORE_COMMIT") {
        throw new Error("fixture-persistence-failure");
      }
      const existing = committed.get(reservation.evidenceId);
      if (existing) {
        assertReceiptEvidenceBindingMatches(existing, reservation);
        return;
      }
      committed.set(reservation.evidenceId, reservation);
      if (failure === "AFTER_COMMIT") {
        throw new Error("fixture-lost-commit-response");
      }
    }

    it("distinguishes a missing object from a completed upload", async () => {
      const missing = await reconcile("fixture-actor-a", binding);
      expect(missing).toBe("MISSING");
      await create("fixture-actor-a", binding, original);
      const uploaded = await reconcile("fixture-actor-a", binding);
      expect(uploaded).toBe("VERIFIED_UNBOUND");
      expect(committed.size).toBe(0);
    });

    it("recovers a verified orphan after persistence fails without rewriting", async () => {
      await create("fixture-actor-a", binding, original);
      const failed = persist(binding, "BEFORE_COMMIT");
      await expect(failed).rejects.toThrow("fixture-persistence-failure");
      const observed = await reconcile("fixture-actor-a", binding);
      expect(observed).toBe("VERIFIED_UNBOUND");
      await persist(binding, "NONE");
      expect(await reconcile("fixture-actor-a", binding)).toBe("COMMITTED");
      expect(writes).toBe(1);
      expect(committed.size).toBe(1);
    });

    it("recognizes a committed binding when the commit response is lost", async () => {
      await create("fixture-actor-a", binding, original);
      const failed = persist(binding, "AFTER_COMMIT");
      await expect(failed).rejects.toThrow("fixture-lost-commit-response");
      expect(await reconcile("fixture-actor-a", binding)).toBe("COMMITTED");
      await persist(binding, "NONE");
      expect(writes).toBe(1);
      expect(committed.size).toBe(1);
    });

    it("does not overwrite or bind a partially written object", async () => {
      const partial = original.subarray(0, 4);
      await writeFile(join(root, binding.object.key), partial, { flag: "wx" });
      const outcome = reconcile("fixture-actor-a", binding);
      await expect(outcome).rejects.toThrow("RECEIPT_BYTE_MISMATCH");
      const retry = create("fixture-actor-a", binding, original);
      await expect(retry).rejects.toMatchObject({ code: "EEXIST" });
      expect(await readFile(join(root, binding.object.key))).toEqual(partial);
      expect(committed.size).toBe(0);
    });

    it("does not treat missing committed bytes as a new upload", async () => {
      await create("fixture-actor-a", binding, original);
      await persist(binding, "NONE");
      await rm(join(root, binding.object.key));
      const outcome = reconcile("fixture-actor-a", binding);
      await expect(outcome).rejects.toMatchObject({ code: "ENOENT" });
      expect(committed.size).toBe(1);
      expect(writes).toBe(1);
    });

    it("denies conflicting reservations before reading or rebinding", async () => {
      await create("fixture-actor-a", binding, original);
      await persist(binding, "NONE");
      const conflicting = {
        ...binding,
        object: createReceiptObjectIdentity(),
      };
      const outcome = reconcile("fixture-actor-a", conflicting);
      await expect(outcome).rejects.toThrow("RECEIPT_EVIDENCE_BINDING_CONFLICT");
      expect(reads).toBe(0);
      expect(committed.get(binding.evidenceId)).toEqual(binding);
    });

    it("denies recovery by another actor before reading bytes", async () => {
      await create("fixture-actor-a", binding, original);
      const outcome = reconcile("fixture-actor-b", binding);
      await expect(outcome).rejects.toThrow("RECEIPT_ACCESS_DENIED");
      expect(reads).toBe(0);
      expect(committed.size).toBe(0);
    });
  });
});
