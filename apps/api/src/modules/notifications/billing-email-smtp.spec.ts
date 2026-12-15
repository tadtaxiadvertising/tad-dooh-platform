import { createServer, type Socket } from "node:net";
import * as nodemailer from "nodemailer";
import { sendBillingEmailOnce } from "./billing-email-attempt";

type Scenario = "accept" | "reject-recipient" | "reject-data" | "drop-data";

// Minimal loopback-only SMTP server. No DNS, credentials, relay or real delivery.
async function smtpFixture(scenario: Scenario) {
  const sockets = new Set<Socket>();
  let connections = 0;
  let recipients = 0;
  let messages = 0;
  let mime = "";
  const server = createServer((socket) => {
    connections++;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    socket.setEncoding("utf8");
    socket.write("220 fixture.invalid ESMTP\r\n");
    let pending = "";
    let data = false;
    socket.on("data", (chunk) => {
      pending += chunk;
      let newline: number;
      while ((newline = pending.indexOf("\r\n")) >= 0) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 2);
        if (data) {
          if (line !== ".") {
            mime += line + "\r\n";
            continue;
          }
          data = false;
          messages++;
          if (scenario === "drop-data") {
            socket.destroy();
            return;
          }
          socket.write(
            scenario === "reject-data"
              ? "451 4.3.0 Fixture temporary refusal\r\n"
              : "250 2.0.0 Fixture accepted\r\n",
          );
          continue;
        }
        if (/^(EHLO|HELO) /i.test(line)) {
          socket.write("250 fixture.invalid\r\n");
        } else if (/^MAIL FROM:/i.test(line)) {
          socket.write("250 2.1.0 Sender OK\r\n");
        } else if (/^RCPT TO:/i.test(line)) {
          recipients++;
          socket.write(
            scenario === "reject-recipient"
              ? "550 5.1.1 Fixture rejected\r\n"
              : "250 2.1.5 Recipient OK\r\n",
          );
        } else if (line === "DATA") {
          data = true;
          socket.write("354 End with dot\r\n");
        } else if (line === "QUIT") {
          socket.end("221 Bye\r\n");
          return;
        } else {
          socket.write("500 Unsupported fixture command\r\n");
        }
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Fixture socket unavailable");
  }
  const transport = nodemailer.createTransport({
    host: "127.0.0.1",
    port: address.port,
    secure: false,
    ignoreTLS: true, // Loopback fixture only, never a production setting.
    pool: false,
    disableFileAccess: true,
    disableUrlAccess: true,
    connectionTimeout: 1500,
    greetingTimeout: 1500,
    socketTimeout: 1500,
  });
  return {
    transport,
    counts: () => ({ connections, recipients, messages }),
    mime: () => mime,
    close: async () => {
      transport.close();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

describe("Billing mail SMTP loopback protocol (#727)", () => {
  const input = {
    from: "sender@example.invalid",
    to: "recipient@example.invalid",
    subject: "Synthetic invoice",
    html: "<p>Local fixture</p>",
    pdf: Buffer.from("%PDF-1.4 synthetic document"),
  };

  it.each<[Scenario, "SENT" | "UNKNOWN", number]>([
    ["accept", "SENT", 1],
    ["reject-recipient", "UNKNOWN", 0],
    ["reject-data", "UNKNOWN", 1],
    ["drop-data", "UNKNOWN", 1],
  ])("classifies %s without retry", async (scenario, expected, messages) => {
    const fixture = await smtpFixture(scenario);
    try {
      const sendMail = jest.fn((message) =>
        fixture.transport.sendMail(message),
      );
      await expect(sendBillingEmailOnce({ sendMail }, input)).resolves.toBe(
        expected,
      );
      expect(sendMail).toHaveBeenCalledTimes(1);
      expect(fixture.counts()).toEqual({
        connections: 1,
        recipients: 1,
        messages,
      });
      if (messages) {
        expect(fixture.mime()).toContain("application/pdf");
        expect(fixture.mime()).toContain("factura.pdf");
        expect(fixture.mime()).toContain(input.pdf.toString("base64"));
      }
    } finally {
      await fixture.close();
    }
  });

  it("does not connect for rejected preflight input", async () => {
    const fixture = await smtpFixture("accept");
    try {
      await expect(
        sendBillingEmailOnce(fixture.transport, {
          ...input,
          to: "a@example.invalid,b@example.invalid",
        }),
      ).resolves.toBe("NOT_SENT");
      expect(fixture.counts()).toEqual({
        connections: 0,
        recipients: 0,
        messages: 0,
      });
    } finally {
      await fixture.close();
    }
  });
});
