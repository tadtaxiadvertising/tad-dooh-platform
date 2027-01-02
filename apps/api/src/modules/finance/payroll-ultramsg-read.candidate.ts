import { canonicalDriverPhone } from "../auth/driver-phone-session.candidate";

type Binding = {
  instanceId: string;
  messageId: number;
  referenceId: string;
  phone: string;
};

type ReadPort = {
  readPage(input: {
    instanceId: string;
    messageId: number;
    page: 1;
    limit: 100;
    status: "all";
  }): Promise<unknown>;
};

type Decision =
  | { kind: "observed"; observation: "ACCEPTED" | "DELIVERED" | "UNKNOWN" }
  | { kind: "unknown" | "unavailable" };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Unwired read-only candidate. The injected port must authenticate the fixed
 * provider instance and enforce a bounded response, no redirects or retries.
 * Its instanceId must come from trusted adapter configuration, not the JSON
 * response. This function does not authenticate that adapter.
 * Binding must originate from a durable, reviewed dispatch record.
 * A single bounded lookup is deliberately incomplete; absence proves nothing.
 */
export async function observeUltraMsgPayrollDelivery(
  port: ReadPort,
  binding: Binding,
): Promise<Decision> {
  if (
    typeof binding.instanceId !== "string" ||
    !/^instance[0-9]{1,20}$/.test(binding.instanceId) ||
    !Number.isSafeInteger(binding.messageId) ||
    binding.messageId <= 0 ||
    typeof binding.referenceId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
      binding.referenceId,
    ) ||
    typeof binding.phone !== "string" ||
    canonicalDriverPhone(binding.phone) !== binding.phone
  ) {
    return { kind: "unknown" };
  }

  try {
    const response = await port.readPage({
      instanceId: binding.instanceId,
      messageId: binding.messageId,
      page: 1,
      limit: 100,
      status: "all",
    });
    if (
      !record(response) ||
      response.instanceId !== binding.instanceId ||
      !record(response.payload)
    ) {
      return { kind: "unknown" };
    }

    const rows: unknown = response.payload.messages;
    if (!Array.isArray(rows) || rows.length > 100 || !rows.every(record)) {
      return { kind: "unknown" };
    }

    const matches = rows.filter(
      (row) =>
        row.id === binding.messageId || row.referenceId === binding.referenceId,
    );
    if (matches.length !== 1) return { kind: "unknown" };
    const message = matches[0];
    const expectedTo = binding.phone.slice(1) + "@c.us";
    if (
      message.id !== binding.messageId ||
      message.referenceId !== binding.referenceId ||
      message.to !== expectedTo ||
      message.type !== "chat" ||
      message.status !== "sent"
    ) {
      return { kind: "unknown" };
    }

    if (message.ack === "device" || message.ack === "read") {
      return { kind: "observed", observation: "DELIVERED" };
    }
    if (message.ack === "server") {
      return { kind: "observed", observation: "ACCEPTED" };
    }
    return { kind: "observed", observation: "UNKNOWN" };
  } catch {
    // No provider body, token, contact data or exception is returned or logged.
    return { kind: "unavailable" };
  }
}
