import { observeUltraMsgPayrollDelivery } from "./payroll-ultramsg-read.candidate";

describe("UltraMsg payroll read-only contract candidate", () => {
  const binding = {
    instanceId: "instance123",
    messageId: 311777,
    referenceId: "11111111-1111-4111-8111-111111111111",
    phone: "+18095550100",
  };
  const message = {
    id: binding.messageId,
    referenceId: binding.referenceId,
    to: "18095550100@c.us",
    type: "chat",
    status: "sent",
    ack: "device",
    body: "synthetic private content",
  };

  function fixture(messages: unknown = [message]) {
    const readPage = jest.fn().mockResolvedValue({
      instanceId: binding.instanceId,
      payload: { messages },
    });
    const run = () => observeUltraMsgPayrollDelivery({ readPage }, binding);
    return { readPage, run };
  }

  it.each([
    ["server", "ACCEPTED"],
    ["device", "DELIVERED"],
    ["read", "DELIVERED"],
    ["pending", "UNKNOWN"],
    ["played", "UNKNOWN"],
    ["unexpected", "UNKNOWN"],
  ])("maps ACK %s conservatively", async (ack, observation) => {
    const f = fixture([{ ...message, ack }]);
    expect(await f.run()).toEqual({ kind: "observed", observation });
    expect(f.readPage).toHaveBeenCalledTimes(1);
    expect(f.readPage).toHaveBeenCalledWith({
      instanceId: binding.instanceId,
      messageId: binding.messageId,
      page: 1,
      limit: 100,
      status: "all",
    });
  });

  it.each(["queue", "unsent", "invalid", "expired"])(
    "does not infer definitive failure or delivery from %s",
    async (status) => {
      const f = fixture([{ ...message, status }]);
      await expect(f.run()).resolves.toEqual({ kind: "unknown" });
    },
  );

  it.each(
    [
      [],
      [{ ...message, id: 311778 }],
      [{ ...message, id: String(binding.messageId) }],
      [message, message],
      [message, { ...message, id: 311778 }],
      [message, { ...message, id: String(binding.messageId) }],
      [{ ...message, referenceId: null }],
      [{ ...message, referenceId: "different" }],
      [{ ...message, to: "18295550100@c.us" }],
      [{ ...message, to: "18095550100@g.us" }],
      [{ ...message, type: "document" }],
      [null, message],
      Array.from({ length: 101 }, () => message),
      null,
    ].map((rows) => [rows]),
  )("does not trust response %#", async (rows) => {
    const f = fixture(rows);
    await expect(f.run()).resolves.toEqual({ kind: "unknown" });
  });

  it("rejects a different authenticated instance", async () => {
    const f = fixture();
    f.readPage.mockResolvedValueOnce({
      instanceId: "instance456",
      payload: { messages: [message] },
    });
    await expect(f.run()).resolves.toEqual({ kind: "unknown" });
  });

  it("does not leak a failed adapter response or retry", async () => {
    const f = fixture();
    f.readPage.mockRejectedValueOnce(new Error("synthetic private error"));
    await expect(f.run()).resolves.toEqual({ kind: "unavailable" });
    expect(f.readPage).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid binding before querying", async () => {
    const f = fixture();
    await expect(
      observeUltraMsgPayrollDelivery(
        { readPage: f.readPage },
        { ...binding, instanceId: "../untrusted" },
      ),
    ).resolves.toEqual({ kind: "unknown" });
    expect(f.readPage).not.toHaveBeenCalled();
  });
});
