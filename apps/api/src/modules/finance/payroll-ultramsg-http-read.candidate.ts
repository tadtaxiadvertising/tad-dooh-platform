type ReadInput = {
  instanceId: string;
  messageId: number;
  page: 1;
  limit: 100;
  status: "all";
};

const maxBytes = 512 * 1024;
const timeoutMs = 5000;
const unavailable = () => new Error("Provider read unavailable");

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Unwired read-only adapter. Use a dedicated, reviewed fetch implementation.
 * UltraMsg requires a query token: deployment must prevent URL capture by
 * telemetry, proxies and instrumentation. No environment access or logging.
 * A single documented list page is intentionally not a complete search.
 */
export function createUltraMsgPayrollReadPort(
  config: { instanceId: string; token: string },
  request: typeof fetch,
) {
  const { instanceId, token } = config;
  if (
    typeof instanceId !== "string" ||
    !/^instance[0-9]{1,20}$/.test(instanceId) ||
    typeof token !== "string" ||
    !token ||
    token.length > 256 ||
    /\s/.test(token)
  ) {
    throw unavailable();
  }

  return {
    async readPage(input: ReadInput): Promise<unknown> {
      if (
        input.instanceId !== instanceId ||
        !Number.isSafeInteger(input.messageId) ||
        input.messageId <= 0 ||
        input.page !== 1 ||
        input.limit !== 100 ||
        input.status !== "all"
      ) {
        throw unavailable();
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const url = new URL(
          "https://api.ultramsg.com/" + instanceId + "/messages",
        );
        url.search = new URLSearchParams({
          token,
          page: "1",
          limit: "100",
          status: "all",
          sort: "desc",
        }).toString();
        const response = await request(url, {
          method: "GET",
          redirect: "error",
          credentials: "omit",
          cache: "no-store",
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        const contentType = response.headers.get("content-type") || "";
        const length = response.headers.get("content-length");
        if (
          controller.signal.aborted ||
          response.status !== 200 ||
          response.redirected ||
          !/^application\/json(?:\s*;|$)/i.test(contentType) ||
          (length !== null &&
            (!/^\d+$/.test(length) || Number(length) > maxBytes)) ||
          !response.body
        ) {
          throw unavailable();
        }

        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (controller.signal.aborted) throw unavailable();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > maxBytes) throw unavailable();
            chunks.push(value);
          }
        } finally {
          reader.releaseLock();
        }
        const json: unknown = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            Buffer.concat(chunks, bytes),
          ),
        );
        if (!record(json) || !Array.isArray(json.messages)) {
          throw unavailable();
        }
        const rows = json.messages;
        if (rows.length > 100 || !rows.every(record)) throw unavailable();

        const fields = ["id", "referenceId", "to", "type", "status", "ack"];
        for (const row of rows) {
          if (
            fields.some((field) => {
              const value = row[field];
              return (
                value != null &&
                typeof value !== "string" &&
                typeof value !== "number"
              );
            })
          ) {
            throw unavailable();
          }
        }

        // Do not return provider bodies, attachments or extra metadata.
        return {
          instanceId,
          payload: {
            messages: rows.map((row) => ({
              id: row.id,
              referenceId: row.referenceId,
              to: row.to,
              type: row.type,
              status: row.status,
              ack: row.ack,
            })),
          },
        };
      } catch {
        throw unavailable();
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    },
  };
}
