// Candidate transport contract for durable subscription delivery (#727).
// Not wired to EmailService or any production caller.
export type BillingMailOutcome = "SENT" | "NOT_SENT" | "UNKNOWN";

export type BillingMailInput = Readonly<{
  to: string;
  from: string;
  subject: string;
  html: string;
  pdf: Buffer;
}>;

type Mail = {
  to: string;
  from: string;
  subject: string;
  html: string;
  attachments: {
    filename: string;
    content: Buffer;
    contentType: string;
  }[];
  disableFileAccess: true;
  disableUrlAccess: true;
};

// The caller must supply a real, non-pooled, non-retrying SMTP transport.
// Stream/mock transports are not evidence of relay acceptance.
type SingleAttemptTransport = {
  sendMail: (message: Mail) => Promise<unknown>;
};

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function singleAddress(value: string): boolean {
  // Intentionally accept only simple ASCII mailbox syntax, never address lists,
  // display names or header controls. Unsupported addresses fail before send.
  return /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(
    value,
  );
}

export async function sendBillingEmailOnce(
  transport: SingleAttemptTransport | null,
  input: BillingMailInput,
): Promise<BillingMailOutcome> {
  if (
    !transport ||
    /[\r\n\x00]/.test(input.to + input.from) ||
    !singleAddress(input.to) ||
    !singleAddress(input.from) ||
    /[\r\n\x00]/.test(input.subject) ||
    !Buffer.isBuffer(input.pdf) ||
    input.pdf.length === 0
  ) {
    return "NOT_SENT";
  }

  try {
    const result = record(
      await transport.sendMail({
        to: input.to,
        from: input.from,
        subject: input.subject,
        html: input.html,
        attachments: [
          {
            filename: "factura.pdf",
            content: input.pdf,
            contentType: "application/pdf",
          },
        ],
        disableFileAccess: true,
        disableUrlAccess: true,
      }),
    );
    // Only an unambiguous final SMTP 250 response for the one intended
    // recipient counts as acceptance by the relay, not inbox delivery.
    if (
      result &&
      Array.isArray(result.accepted) &&
      result.accepted.length === 1 &&
      result.accepted[0] === input.to &&
      Array.isArray(result.rejected) &&
      result.rejected.length === 0 &&
      typeof result.response === "string" &&
      /^250(?: |$)/.test(result.response)
    ) {
      return "SENT";
    }
    return "UNKNOWN";
  } catch {
    // A thrown error can follow acceptance. Do not infer NOT_SENT from
    // timeouts, disconnects, or a generic provider failure.
    return "UNKNOWN";
  }
}
