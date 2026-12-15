import * as nodemailer from "nodemailer";
import { createBillingSmtpTransport } from "./billing-smtp-transport";

jest.mock("nodemailer", () => ({ createTransport: jest.fn() }));

describe("Billing SMTP transport configuration (#727)", () => {
  const createTransport = jest.mocked(nodemailer.createTransport);
  const config = {
    host: "smtp-relay.brevo.com",
    port: "587",
    user: "fixture",
    password: "synthetic-fixture-only",
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each<[string, boolean, boolean]>([
    ["465", true, false],
    ["587", false, true],
  ])("requires TLS on port %s", (port, secure, requireTLS) => {
    createBillingSmtpTransport({ ...config, port });
    expect(createTransport).toHaveBeenCalledTimes(1);
    expect(createTransport).toHaveBeenCalledWith({
      host: config.host,
      port: Number(port),
      secure,
      requireTLS,
      ignoreTLS: false,
      tls: {
        servername: config.host,
        rejectUnauthorized: true,
        minVersion: "TLSv1.2",
      },
      auth: { user: config.user, pass: config.password },
      pool: false,
      disableFileAccess: true,
      disableUrlAccess: true,
      logger: false,
      debug: false,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 30000,
    });
  });

  it("fails closed without fallback or transport creation", () => {
    for (const invalid of [
      {},
      { ...config, host: "127.0.0.1" },
      { ...config, host: "smtp-relay.brevo.com.example.invalid" },
      { ...config, port: "25" },
      { ...config, port: "587junk" },
      { ...config, user: undefined },
      { ...config, password: " " },
      { ...config, user: "fixture\r\n" },
    ]) {
      expect(createBillingSmtpTransport(invalid)).toBeNull();
    }
    expect(createTransport).not.toHaveBeenCalled();
  });
});
