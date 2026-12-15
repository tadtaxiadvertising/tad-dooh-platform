import { sendBillingEmailOnce } from "./billing-email-attempt";

describe("Single-attempt billing mail contract (#727)", () => {
  const input = {
    to: "recipient@example.invalid",
    from: "sender@example.invalid",
    subject: "Synthetic invoice",
    html: "<p>Fixture</p>",
    pdf: Buffer.from("%PDF-1.4 fixture"),
  };

  it("accepts only a final positive relay response for the intended recipient", async () => {
    const sendMail = jest.fn(async () => ({
      accepted: [input.to],
      rejected: [],
      response: "250 queued",
    }));
    await expect(sendBillingEmailOnce({ sendMail }, input)).resolves.toBe(
      "SENT",
    );
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail).toHaveBeenCalledWith({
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
    });
  });

  it("fails before transport invocation for unavailable transport or unsafe inputs", async () => {
    const sendMail = jest.fn();
    await expect(sendBillingEmailOnce(null, input)).resolves.toBe("NOT_SENT");
    for (const invalid of [
      { ...input, to: "a@example.invalid,b@example.invalid" },
      { ...input, to: input.to + "\n" },
      { ...input, from: "Sender <sender@example.invalid>" },
      { ...input, subject: "Invoice\r\nBcc: other@example.invalid" },
      { ...input, pdf: Buffer.alloc(0) },
    ]) {
      await expect(sendBillingEmailOnce({ sendMail }, invalid)).resolves.toBe(
        "NOT_SENT",
      );
    }
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("never retries a transport exception or exposes its details", async () => {
    const sendMail = jest.fn(async () => {
      throw new Error("Synthetic disconnect after DATA");
    });
    await expect(sendBillingEmailOnce({ sendMail }, input)).resolves.toBe(
      "UNKNOWN",
    );
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it("quarantines mock, partial, mismatched and unproven responses", async () => {
    const responses = [
      { success: true, messageId: "mock-fixture" },
      { accepted: [input.to], rejected: [], response: "250-more" },
      { accepted: [input.to], rejected: [], response: "451 later" },
      {
        accepted: [input.to],
        rejected: ["other@example.invalid"],
        response: "250 queued",
      },
      {
        accepted: ["other@example.invalid"],
        rejected: [],
        response: "250 queued",
      },
      { accepted: [], rejected: [input.to], response: "550 rejected" },
      null,
    ];
    for (const response of responses) {
      const sendMail = jest.fn(async () => response);
      await expect(sendBillingEmailOnce({ sendMail }, input)).resolves.toBe(
        "UNKNOWN",
      );
      expect(sendMail).toHaveBeenCalledTimes(1);
    }
  });
});
