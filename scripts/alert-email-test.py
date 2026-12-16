import contextlib
import importlib.util
import io
import os
import pathlib
import unittest
from unittest.mock import patch, Mock

spec = importlib.util.spec_from_file_location("alert_email", pathlib.Path(__file__).with_name("alert-email.py"))
alert = importlib.util.module_from_spec(spec)
spec.loader.exec_module(alert)
ENV = {"SMTP_USER": "fixture-user", "SMTP_PASSWORD": "fixture-only", "SENDER_EMAIL": "sender@example.invalid", "RECEIVER_EMAIL": "receiver@example.invalid"}
ARGS = ["api", "FAILED", 'quote " and newline\nsynthetic']


class AlertTest(unittest.TestCase):
    def run_alert(self, env, args=ARGS, refused=None, error=None):
        client = Mock()
        client.send_message.return_value = {} if refused is None else refused
        client.starttls.side_effect = error
        out = io.StringIO()
        with patch.dict(os.environ, env, clear=True), patch.object(alert.smtplib, "SMTP", return_value=client) as smtp, patch.object(alert.smtplib, "SMTP_SSL", return_value=client) as implicit, contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            result = alert.main(args)
        for secret in (ENV["SMTP_PASSWORD"], ENV["SMTP_USER"], ENV["RECEIVER_EMAIL"], ARGS[2]):
            self.assertNotIn(secret, out.getvalue())
        return result, client, smtp, implicit, out.getvalue()

    def test_missing_config(self):
        result, client, smtp, implicit, _ = self.run_alert({})
        self.assertEqual(result, 2)
        smtp.assert_not_called()
        implicit.assert_not_called()

    def test_starttls_before_auth(self):
        result, client, smtp, implicit, output = self.run_alert(ENV)
        self.assertEqual(result, 0)
        self.assertEqual([call[0] for call in client.method_calls], ["ehlo", "starttls", "ehlo", "login", "send_message", "close"])
        context = client.starttls.call_args.kwargs["context"]
        self.assertTrue(context.check_hostname)
        self.assertEqual(context.verify_mode, alert.ssl.CERT_REQUIRED)
        self.assertIn(ARGS[2], client.send_message.call_args.args[0].get_content())
        self.assertIn("accepted", output)
        smtp.assert_called_once_with(alert.HOST, 587, timeout=10)
        implicit.assert_not_called()

    def test_implicit_tls(self):
        result, client, smtp, implicit, _ = self.run_alert({**ENV, "SMTP_PORT": "465"})
        self.assertEqual(result, 0)
        smtp.assert_not_called()
        implicit.assert_called_once()
        self.assertTrue(implicit.call_args.kwargs["context"].check_hostname)
        client.starttls.assert_not_called()

    def test_reject_host_port_and_header_injection(self):
        for env, args in [({**ENV, "SMTP_HOST": "example.invalid"}, ARGS), ({**ENV, "SMTP_PORT": "25"}, ARGS), (ENV, ["api\r\nBcc: x", "FAIL", "fixture"]), ({**ENV, "RECEIVER_EMAIL": "x@example.invalid,y@example.invalid"}, ARGS)]:
            result, _, smtp, implicit, _ = self.run_alert(env, args)
            self.assertEqual(result, 2)
            smtp.assert_not_called()
            implicit.assert_not_called()

    def test_tls_failure_never_authenticates(self):
        result, client, _, _, _ = self.run_alert(ENV, error=RuntimeError(ENV["SMTP_PASSWORD"]))
        self.assertEqual(result, 1)
        client.login.assert_not_called()
        client.send_message.assert_not_called()
        client.close.assert_called_once()

    def test_refusal_no_retry(self):
        result, client, _, _, output = self.run_alert(ENV, refused={ENV["RECEIVER_EMAIL"]: (550, b"synthetic")})
        self.assertEqual(result, 1)
        client.send_message.assert_called_once()
        self.assertNotIn("accepted by", output)


if __name__ == "__main__":
    unittest.main()
