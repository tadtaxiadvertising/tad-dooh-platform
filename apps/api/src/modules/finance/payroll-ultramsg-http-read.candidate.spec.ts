import { createUltraMsgPayrollReadPort } from "./payroll-ultramsg-http-read.candidate";

describe("UltraMsg bounded HTTP read candidate", () => {
  const binding = {
    instanceId: "instance123",
    messageId: 311777,
    page: 1 as const,
    limit: 100 as const,
    status: "all" as const,
  };
  const token = "synthetic-fixture-token";
  const row = {
    id: 311777,
    referenceId: "fixture-reference",
    to: "18095550100@c.us",
    type: "chat",
    status: "sent",
    ack: "device",
    body: "private fixture message",
  };
  function fixture() {
    const request = jest.fn<
      ReturnType<typeof fetch>,
      Parameters<typeof fetch>
    >();
    request.mockResolvedValue(
      new Response(JSON.stringify({ messages: [row] }), {
        headers: { "content-type": "application/json" },
      }),
    );
    const port = createUltraMsgPayrollReadPort(
      { instanceId: binding.instanceId, token },
      request,
    );
    return { request, port };
  }

  it("uses only a fixed HTTPS GET and strips unrelated response fields", async () => {
    const { port, request } = fixture();
    const result = await port.readPage(binding);
    expect(result).toEqual({
      instanceId: binding.instanceId,
      payload: {
        messages: [
          {
            id: row.id,
            referenceId: row.referenceId,
            to: row.to,
            type: row.type,
            status: row.status,
            ack: row.ack,
          },
        ],
      },
    });
    const [input, init] = request.mock.calls[0];
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe(
      "https://api.ultramsg.com/instance123/messages",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      token,
      page: "1",
      limit: "100",
      status: "all",
      sort: "desc",
    });
    expect(init).toMatchObject({
      method: "GET",
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      signal: expect.any(AbortSignal),
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    { instanceId: "instance456" },
    { page: 2 },
    { limit: 101 },
    { messageId: 0 },
    { status: "sent" },
  ])("rejects a mismatched read boundary", async (change) => {
    const { request, port } = fixture();
    await expect(
      port.readPage({ ...binding, ...change } as typeof binding),
    ).rejects.toThrow("Provider read unavailable");
    expect(request).not.toHaveBeenCalled();
  });

  it.each([301, 401, 429, 500])(
    "rejects HTTP %i without retry",
    async (status) => {
      const { request, port } = fixture();
      request.mockResolvedValueOnce(
        new Response("private response", {
          status,
          headers: { location: "https://example.invalid/" },
        }),
      );
      await expect(port.readPage(binding)).rejects.toThrow(
        "Provider read unavailable",
      );
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["text/html", "<html>fixture</html>"],
    ["application/json", "{"],
    ["application/json", '{"messages":null}'],
    ["application/json", '{"messages":[null]}'],
    [
      "application/json",
      JSON.stringify({ messages: [{ ...row, ack: { body: "private" } }] }),
    ],
    ["application/json", JSON.stringify({ messages: Array(101).fill(row) })],
  ])("rejects an invalid payload", async (contentType, body) => {
    const { request, port } = fixture();
    request.mockResolvedValueOnce(
      new Response(body, { headers: { "content-type": contentType } }),
    );
    await expect(port.readPage(binding)).rejects.toThrow(
      "Provider read unavailable",
    );
  });

  it("rejects both declared and streamed oversize responses", async () => {
    const { request, port } = fixture();
    request.mockResolvedValueOnce(
      new Response("{}", {
        headers: {
          "content-type": "application/json",
          "content-length": "524289",
        },
      }),
    );
    await expect(port.readPage(binding)).rejects.toThrow(
      "Provider read unavailable",
    );
    request.mockResolvedValueOnce(
      new Response("x".repeat(524289), {
        headers: { "content-type": "application/json" },
      }),
    );
    await expect(port.readPage(binding)).rejects.toThrow(
      "Provider read unavailable",
    );
  });

  it("aborts a stalled request at the total deadline", async () => {
    jest.useFakeTimers();
    try {
      const { request, port } = fixture();
      request.mockImplementationOnce((_url, init) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new Error("fixture aborted"));
          });
        });
      });
      const result = expect(port.readPage(binding)).rejects.toThrow(
        "Provider read unavailable",
      );
      await jest.advanceTimersByTimeAsync(5000);
      await result;
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("sanitizes transport errors and does not retry", async () => {
    const { request, port } = fixture();
    request.mockRejectedValueOnce(new Error(token));
    await expect(port.readPage(binding)).rejects.toThrow(
      /^Provider read unavailable$/,
    );
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("does not accept a redirected response even from an injected transport", async () => {
    const { request, port } = fixture();
    const response = new Response(JSON.stringify({ messages: [row] }), {
      headers: { "content-type": "application/json" },
    });
    Object.defineProperty(response, "redirected", { value: true });
    request.mockResolvedValueOnce(response);
    await expect(port.readPage(binding)).rejects.toThrow(
      "Provider read unavailable",
    );
  });

  it("rejects invalid configuration before transport construction", () => {
    const { request } = fixture();
    expect(() =>
      createUltraMsgPayrollReadPort({ instanceId: "../bad", token }, request),
    ).toThrow("Provider read unavailable");
    expect(() =>
      createUltraMsgPayrollReadPort(
        { instanceId: binding.instanceId, token: "" },
        request,
      ),
    ).toThrow("Provider read unavailable");
    expect(request).not.toHaveBeenCalled();
  });
});
