"""Single-attempt SMTP relay acceptance, not inbox delivery."""
import os
import re
import smtplib
import ssl
import sys
from email.message import EmailMessage

HOST = "smtp-relay.brevo.com"
MAILBOX = re.compile(r"[A-Za-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")


def main(args):
    if len(args) != 3 or any(not value or len(value) > 1000 for value in args):
        print("Usage: alert-email.sh SERVICE STATUS DETAILS", file=sys.stderr)
        return 2
    service, status, details = args
    if any(ord(char) < 32 or ord(char) == 127 for char in service + status):
        print("Invalid alert header", file=sys.stderr)
        return 2
    host = os.environ.get("SMTP_HOST", HOST)
    port = os.environ.get("SMTP_PORT", "587")
    user = os.environ.get("SMTP_USER")
    password = os.environ.get("SMTP_PASSWORD")
    sender = os.environ.get("SENDER_EMAIL")
    recipient = os.environ.get("RECEIVER_EMAIL")
    if (host != HOST or port not in ("465", "587") or not user or not password
            or not sender or not recipient or not MAILBOX.fullmatch(sender)
            or not MAILBOX.fullmatch(recipient)):
        print("Alert SMTP configuration missing or invalid", file=sys.stderr)
        return 2

    client = None
    try:
        message = EmailMessage()
        message["From"] = sender
        message["To"] = recipient
        message["Subject"] = f"[TAD DOOH] {status} — {service}"
        message.set_content(f"Servicio: {service}\nEstado: {status}\nDetalles: {details}\n")
        context = ssl.create_default_context()
        if port == "465":
            client = smtplib.SMTP_SSL(HOST, 465, timeout=10, context=context)
        else:
            client = smtplib.SMTP(HOST, 587, timeout=10)
            client.ehlo()
            client.starttls(context=context)
            client.ehlo()
        client.login(user, password)
        refused = client.send_message(message, from_addr=sender, to_addrs=[recipient])
        if refused != {}:
            print("Alert relay did not confirm acceptance", file=sys.stderr)
            return 1
    except Exception:
        # Never emit raw provider errors, addresses, credentials or alert body.
        print("Alert relay acceptance not confirmed", file=sys.stderr)
        return 1
    finally:
        if client is not None:
            try:
                client.close()
            except Exception:
                pass  # Connection teardown cannot undo confirmed acceptance.
    print("Alert accepted by SMTP relay")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
