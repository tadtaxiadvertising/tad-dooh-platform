import * as nodemailer from "nodemailer";

// Candidate factory for #727. Deliberately not registered or invoked by
// EmailService, the billing scheduler, or any production caller.
export type BillingSmtpConfig = Readonly<{
  host?: string;
  port?: string;
  user?: string;
  password?: string;
}>;

export function createBillingSmtpTransport(config: BillingSmtpConfig) {
  // Limit this candidate to the existing Brevo relay. Do not silently
  // fall back to another host, port, credential, or mock transport.
  if (
    config.host !== "smtp-relay.brevo.com" ||
    (config.port !== "465" && config.port !== "587") ||
    !config.user?.trim() ||
    !config.password?.trim() ||
    /[\r\n\x00]/.test(config.user + config.password)
  ) {
    return null;
  }

  const secure = config.port === "465";
  return nodemailer.createTransport({
    host: config.host,
    port: Number(config.port),
    secure,
    requireTLS: !secure,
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
}
