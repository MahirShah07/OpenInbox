#!/usr/bin/env python3
"""
Lightweight SMTP-to-Microsoft-Graph Relay & HTTP API powered by OpenInbox-Mail.
Allows TrueNAS, Gitea, Nextcloud, and scripts to send via Microsoft Graph without holding Azure secrets.
"""
import base64
import datetime as dt
import email
import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from email import policy
from http.server import BaseHTTPRequestHandler, HTTPServer

from aiosmtpd.controller import Controller
from aiosmtpd.smtp import AuthResult, LoginPassword

TENANT_ID = os.environ["M365_TENANT_ID"]
CLIENT_ID = os.environ["M365_CLIENT_ID"]
CLIENT_SECRET = os.environ["M365_CLIENT_SECRET"]
DEFAULT_SENDER = os.environ.get("M365_DEFAULT_SENDER", "cloud@reekhav.com")
SECRET_EXPIRY = os.environ.get("M365_SECRET_EXPIRY", "2028-12-19")
PFX_B64 = os.environ.get("M365_PFX_B64", "")
PFX_PASSWORD = os.environ.get("M365_PFX_PASSWORD", "")
RELAY_SMTP_USER = os.environ.get("RELAY_SMTP_USER", "openinbox-relay")
RELAY_SMTP_PASS = os.environ.get("RELAY_SMTP_PASS", "")
RELAY_API_KEY = os.environ.get("RELAY_API_KEY", "")
PG_DSN = os.environ.get("OPENINBOX_PG_DSN", "")
SMTP_PORT = int(os.environ.get("SMTP_PORT", "2525"))
HTTP_PORT = int(os.environ.get("HTTP_PORT", "31079"))

try:
    import psycopg
except ImportError:
    psycopg = None


def ensure_pg_table():
    if not PG_DSN or not psycopg:
        return
    with psycopg.connect(PG_DSN, autocommit=True) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS openinbox_attachments (
                key TEXT PRIMARY KEY,
                content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
                data BYTEA NOT NULL,
                size_bytes INTEGER NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )

_token_lock = threading.Lock()
_cached_token = {"value": None, "expires_at": 0.0}
_exo_token = {"value": None, "expires_at": 0.0}
_exo_alias_cache: set[str] = set()
_send_from_alias_enabled = False


def _b64u(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def get_exo_token() -> str:
    if not PFX_B64:
        raise RuntimeError("M365_PFX_B64 is not configured")
    now = int(dt.datetime.now(dt.timezone.utc).timestamp())
    if _exo_token["value"] and _exo_token["expires_at"] > now + 60:
        return _exo_token["value"]

    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import padding
    from cryptography.hazmat.primitives.serialization import pkcs12

    private_key, cert, _ = pkcs12.load_key_and_certificates(
        base64.b64decode(PFX_B64),
        PFX_PASSWORD.encode("utf-8") if PFX_PASSWORD else None,
    )
    sha1_fp = cert.fingerprint(hashes.SHA1())
    token_url = f"https://login.microsoftonline.com/{urllib.parse.quote(TENANT_ID)}/oauth2/v2.0/token"
    header = {"alg": "RS256", "typ": "JWT", "x5t": _b64u(sha1_fp)}
    claims = {
        "aud": token_url,
        "iss": CLIENT_ID,
        "sub": CLIENT_ID,
        "jti": str(uuid.uuid4()),
        "nbf": now - 60,
        "exp": now + 600,
    }
    signing_input = f"{_b64u(json.dumps(header).encode())}.{_b64u(json.dumps(claims).encode())}".encode("ascii")
    sig = private_key.sign(signing_input, padding.PKCS1v15(), hashes.SHA256())
    assertion = f"{signing_input.decode('ascii')}.{_b64u(sig)}"

    data = urllib.parse.urlencode(
        {
            "client_id": CLIENT_ID,
            "client_assertion_type": "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
            "client_assertion": assertion,
            "scope": "https://outlook.office365.com/.default",
            "grant_type": "client_credentials",
        }
    ).encode("utf-8")
    req = urllib.request.Request(token_url, data=data, method="POST")
    req.add_header("Content-Type", "application/x-www-form-urlencoded")
    with urllib.request.urlopen(req, timeout=20) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    _exo_token["value"] = payload["access_token"]
    _exo_token["expires_at"] = now + int(payload.get("expires_in", 3600))
    return _exo_token["value"]


def exo_invoke(cmdlet: str, params: dict) -> dict:
    tok = get_exo_token()
    url = f"https://outlook.office365.com/adminapi/beta/{urllib.parse.quote(TENANT_ID)}/InvokeCommand"
    body = json.dumps({"CmdletInput": {"CmdletName": cmdlet, "Parameters": params}}).encode("utf-8")
    req = urllib.request.Request(url, data=body, method="POST")
    req.add_header("Authorization", f"Bearer {tok}")
    req.add_header("Content-Type", "application/json")
    req.add_header("X-AnchorMailbox", f"UPN:{DEFAULT_SENDER}")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"EXO {cmdlet} failed ({e.code}): {e.read().decode('utf-8', errors='replace')}") from e


def ensure_alias_exo(address: str, mailbox: str | None = None, display_name: str | None = None) -> dict:
    addr = address.strip().lower()
    target = (mailbox or DEFAULT_SENDER).strip()
    dname = (display_name or addr.split("@")[0]).strip()
    if not addr:
        return {"ok": True, "address": addr, "mode": "empty"}
    if addr == target.lower():
        return {"ok": True, "address": addr, "mode": "primary"}

    # 1. Check if a dedicated mailbox (e.g. free Shared Mailbox) already exists with PrimarySmtpAddress == addr
    try:
        existing_mb = exo_invoke("Get-Mailbox", {"Identity": addr})
        rows = existing_mb.get("value") or []
        if rows and (rows[0].get("PrimarySmtpAddress") or "").strip().lower() == addr:
            cur_name = rows[0].get("DisplayName") or ""
            if display_name and cur_name != dname:
                exo_invoke("Set-Mailbox", {"Identity": addr, "DisplayName": dname})
            _exo_alias_cache.add(addr)
            return {"ok": True, "address": addr, "displayName": dname, "mode": "shared-mailbox-exists"}
    except RuntimeError:
        pass

    # 2. If it was previously an alias on default mailbox, remove it so we can create a Shared Mailbox
    try:
        mb = exo_invoke("Get-Mailbox", {"Identity": target})
        rows = mb.get("value") or []
        if rows:
            addrs = list(rows[0].get("EmailAddresses") or [])
            filtered = [e for e in addrs if e.lower() != f"smtp:{addr}"]
            if len(filtered) != len(addrs):
                exo_invoke("Set-Mailbox", {"Identity": target, "EmailAddresses": filtered})
    except RuntimeError:
        pass

    # 3. Create a free Shared Mailbox with the exact DisplayName & PrimarySmtpAddress
    safe_alias = "".join(ch if ch.isalnum() else "." for ch in addr).strip(".")[:55]
    unique_name = f"{dname} ({addr})"[:64]
    exo_invoke(
        "New-Mailbox",
        {
            "Shared": True,
            "Name": unique_name,
            "DisplayName": dname,
            "Alias": safe_alias,
            "PrimarySmtpAddress": addr,
        },
    )
    _exo_alias_cache.add(addr)
    return {"ok": True, "address": addr, "displayName": dname, "mode": "shared-mailbox-created"}


def get_graph_token() -> str:
    now = dt.datetime.now(dt.timezone.utc).timestamp()
    with _token_lock:
        if _cached_token["value"] and _cached_token["expires_at"] > now + 60:
            return _cached_token["value"]
        url = f"https://login.microsoftonline.com/{urllib.parse.quote(TENANT_ID)}/oauth2/v2.0/token"
        data = urllib.parse.urlencode(
            {
                "client_id": CLIENT_ID,
                "client_secret": CLIENT_SECRET,
                "scope": "https://graph.microsoft.com/.default",
                "grant_type": "client_credentials",
            }
        ).encode("utf-8")
        req = urllib.request.Request(url, data=data, method="POST")
        req.add_header("Content-Type", "application/x-www-form-urlencoded")
        with urllib.request.urlopen(req, timeout=20) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        token = payload["access_token"]
        expires_in = int(payload.get("expires_in", 3600))
        _cached_token["value"] = token
        _cached_token["expires_at"] = now + expires_in
        return token


def secret_status() -> dict:
    try:
        exp = dt.date.fromisoformat(SECRET_EXPIRY)
        days_left = (exp - dt.date.today()).days
    except ValueError:
        return {"expiry": SECRET_EXPIRY, "daysLeft": None, "status": "unknown"}
    status = "expired" if days_left < 0 else "warning" if days_left <= 30 else "ok"
    return {
        "expiry": SECRET_EXPIRY,
        "daysLeft": days_left,
        "status": status,
        "app": "OpenInbox-Mail",
        "clientId": CLIENT_ID,
    }


def send_via_graph(
    from_addr: str,
    to_addrs: list[str],
    subject: str,
    body_text: str = "",
    body_html: str = "",
    cc_addrs: list[str] | None = None,
    bcc_addrs: list[str] | None = None,
    reply_to: str | None = None,
    attachments: list[dict] | None = None,
) -> None:
    token = get_graph_token()
    mailbox = DEFAULT_SENDER.strip() or from_addr.strip()
    fmt = lambda addr: {"emailAddress": {"address": addr.strip()}}
    message: dict = {
        "subject": subject or "(No subject)",
        "body": {
            "contentType": "HTML" if body_html else "Text",
            "content": body_html or body_text or "",
        },
        "toRecipients": [fmt(a) for a in to_addrs if a.strip()],
    }
    if cc_addrs:
        message["ccRecipients"] = [fmt(a) for a in cc_addrs if a.strip()]
    if bcc_addrs:
        message["bccRecipients"] = [fmt(a) for a in bcc_addrs if a.strip()]
    if reply_to:
        message["replyTo"] = [fmt(reply_to)]
    if from_addr and from_addr.strip():
        message["from"] = fmt(from_addr)
    if attachments:
        message["attachments"] = attachments

    url = f"https://graph.microsoft.com/v1.0/users/{urllib.parse.quote(mailbox)}/sendMail"
    payload = json.dumps({"message": message, "saveToSentItems": True}).encode("utf-8")
    req = urllib.request.Request(url, data=payload, method="POST")
    req.add_header("Authorization", f"Bearer {token}")
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            resp.read()
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Graph sendMail failed ({e.code}): {err_body}") from e


def authenticator(server, session, envelope, mechanism, auth_data):
    fail = AuthResult(success=False, handled=False)
    if not RELAY_SMTP_PASS:
        return AuthResult(success=True)
    if not isinstance(auth_data, LoginPassword):
        return fail
    user = auth_data.username.decode("utf-8", errors="replace") if isinstance(auth_data.username, bytes) else auth_data.username
    pwd = auth_data.password.decode("utf-8", errors="replace") if isinstance(auth_data.password, bytes) else auth_data.password
    if user == RELAY_SMTP_USER and pwd == RELAY_SMTP_PASS:
        return AuthResult(success=True)
    if pwd.startswith("oi_tok_"):
        try:
            verify_url = os.environ.get("OPENINBOX_VERIFY_SMTP_URL", "https://mail.mahirshah.dev/api/v1/verify-smtp")
            req = urllib.request.Request(
                verify_url,
                data=json.dumps({"username": user, "password": pwd}).encode("utf-8"),
                method="POST",
            )
            req.add_header("Content-Type", "application/json")
            with urllib.request.urlopen(req, timeout=8) as resp:
                if resp.status == 200:
                    return AuthResult(success=True)
        except Exception:
            pass
    return fail


class GraphSmtpHandler:
    async def handle_DATA(self, server, session, envelope):
        try:
            msg = email.message_from_bytes(envelope.content, policy=policy.default)
            from_addr = envelope.mail_from or msg.get("From", DEFAULT_SENDER)
            to_addrs = list(envelope.rcpt_tos)
            subject = str(msg.get("Subject", "(No subject)"))
            body_text = ""
            body_html = ""
            attachments = []

            if msg.is_multipart():
                for part in msg.walk():
                    ctype = part.get_content_type()
                    disp = str(part.get("Content-Disposition", ""))
                    if "attachment" in disp:
                        raw = part.get_payload(decode=True) or b""
                        attachments.append(
                            {
                                "@odata.type": "#microsoft.graph.fileAttachment",
                                "name": part.get_filename() or "attachment",
                                "contentType": ctype,
                                "contentBytes": base64.b64encode(raw).decode("ascii"),
                            }
                        )
                    elif ctype == "text/html" and not body_html:
                        body_html = part.get_content()
                    elif ctype == "text/plain" and not body_text:
                        body_text = part.get_content()
            else:
                if msg.get_content_type() == "text/html":
                    body_html = msg.get_content()
                else:
                    body_text = msg.get_content()

            send_via_graph(
                from_addr=from_addr,
                to_addrs=to_addrs,
                subject=subject,
                body_text=body_text,
                body_html=body_html,
                attachments=attachments or None,
            )
            return "250 Message accepted and sent via Microsoft Graph"
        except Exception as e:
            print(f"[SMTP ERROR] {e}", flush=True)
            return f"451 Temporary relay failure: {e}"


class RelayHttpHandler(BaseHTTPRequestHandler):
    def _send_json(self, code: int, data: dict):
        body = json.dumps(data).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self) -> bool:
        if not RELAY_API_KEY:
            return True
        auth = self.headers.get("Authorization", "")
        return auth == f"Bearer {RELAY_API_KEY}"

    def do_GET(self):
        if self.path == "/health":
            return self._send_json(200, {"ok": True, "service": "openinbox-m365-relay"})
        if self.path == "/api/secret-status":
            return self._send_json(200, secret_status())
        if self.path.startswith("/api/mailbox/check"):
            if not self._authorized():
                return self._send_json(401, {"error": "Unauthorized"})
            qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            addr = (qs.get("address", [""])[0] or "").strip().lower()
            if not addr:
                return self._send_json(400, {"error": "address required"})
            try:
                rows = exo_invoke("Get-Recipient", {"Identity": addr})
                if rows:
                    r = rows[0]
                    return self._send_json(200, {
                        "ok": True,
                        "exists": True,
                        "address": addr,
                        "displayName": r.get("DisplayName") or r.get("Name") or addr,
                        "recipientType": r.get("RecipientTypeDetails") or r.get("RecipientType") or "Mailbox",
                    })
            except Exception:
                pass
            try:
                token = get_graph_token()
                filt = urllib.parse.quote(f"mail eq '{addr}' or userPrincipalName eq '{addr}'")
                req = urllib.request.Request(f"https://graph.microsoft.com/v1.0/users?$filter={filt}&$select=id,displayName,mail,userPrincipalName", method="GET")
                req.add_header("Authorization", f"Bearer {token}")
                with urllib.request.urlopen(req, timeout=15) as resp:
                    vals = json.loads(resp.read().decode("utf-8")).get("value") or []
                if vals:
                    u = vals[0]
                    return self._send_json(200, {"ok": True, "exists": True, "address": addr, "displayName": u.get("displayName") or addr, "recipientType": "User"})
            except Exception:
                pass
            return self._send_json(200, {"ok": True, "exists": False, "address": addr})
        if self.path.startswith("/api/storage/blobs/"):
            if not self._authorized():
                return self._send_json(401, {"error": "Unauthorized"})
            if not PG_DSN or not psycopg:
                return self._send_json(503, {"error": "Postgres storage not configured"})
            key = urllib.parse.unquote(self.path[len("/api/storage/blobs/"):])
            with psycopg.connect(PG_DSN) as conn:
                row = conn.execute("SELECT content_type, data FROM openinbox_attachments WHERE key = %s", (key,)).fetchone()
            if not row:
                return self._send_json(404, {"error": "Not found"})
            ctype, blob = row[0], bytes(row[1])
            rng = self.headers.get("Range")
            if rng and rng.startswith("bytes="):
                start_s, _, end_s = rng[6:].partition("-")
                start = int(start_s) if start_s else 0
                end = int(end_s) if end_s else len(blob) - 1
                chunk = blob[start:end + 1]
                self.send_response(206)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(chunk)))
                self.send_header("Content-Range", f"bytes {start}-{end}/{len(blob)}")
                self.end_headers()
                self.wfile.write(chunk)
                return
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(blob)))
            self.end_headers()
            self.wfile.write(blob)
            return
        return self._send_json(404, {"error": "Not found"})

    def do_PUT(self):
        if not self._authorized():
            return self._send_json(401, {"error": "Unauthorized"})
        if self.path.startswith("/api/storage/blobs/"):
            if not PG_DSN or not psycopg:
                return self._send_json(503, {"error": "Postgres storage not configured"})
            key = urllib.parse.unquote(self.path[len("/api/storage/blobs/"):])
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            ctype = self.headers.get("Content-Type", "application/octet-stream")
            with psycopg.connect(PG_DSN, autocommit=True) as conn:
                conn.execute(
                    """
                    INSERT INTO openinbox_attachments (key, content_type, data, size_bytes)
                    VALUES (%s, %s, %s, %s)
                    ON CONFLICT (key) DO UPDATE SET content_type = EXCLUDED.content_type, data = EXCLUDED.data, size_bytes = EXCLUDED.size_bytes
                    """,
                    (key, ctype, raw, len(raw)),
                )
            return self._send_json(200, {"ok": True, "key": key, "bytes": len(raw)})
        return self._send_json(404, {"error": "Not found"})

    def do_DELETE(self):
        if not self._authorized():
            return self._send_json(401, {"error": "Unauthorized"})
        if self.path.startswith("/api/storage/blobs/"):
            if not PG_DSN or not psycopg:
                return self._send_json(503, {"error": "Postgres storage not configured"})
            key = urllib.parse.unquote(self.path[len("/api/storage/blobs/"):])
            with psycopg.connect(PG_DSN, autocommit=True) as conn:
                conn.execute("DELETE FROM openinbox_attachments WHERE key = %s", (key,))
            return self._send_json(200, {"ok": True})
        return self._send_json(404, {"error": "Not found"})

    def do_POST(self):
        if self.path != "/api/mailbox/ensure-alias" and not self._authorized():
            return self._send_json(401, {"error": "Unauthorized"})
        if self.path == "/api/storage/test":
            try:
                ensure_pg_table()
                with psycopg.connect(PG_DSN) as conn:
                    cnt = conn.execute("SELECT COUNT(*) FROM openinbox_attachments").fetchone()[0]
                return self._send_json(200, {"ok": True, "attachments": cnt})
            except Exception as e:
                return self._send_json(500, {"ok": False, "error": str(e)})
        length = int(self.headers.get("Content-Length", "0"))
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        except json.JSONDecodeError:
            return self._send_json(400, {"error": "Invalid JSON"})

        if self.path == "/api/relay/send":
            to = body.get("to") or []
            if isinstance(to, str):
                to = [to]
            if not to:
                return self._send_json(400, {"error": "'to' is required"})
            try:
                send_via_graph(
                    from_addr=body.get("from", DEFAULT_SENDER),
                    to_addrs=to,
                    subject=body.get("subject", "(No subject)"),
                    body_text=body.get("text", ""),
                    body_html=body.get("html", ""),
                    cc_addrs=body.get("cc"),
                    bcc_addrs=body.get("bcc"),
                    reply_to=body.get("replyTo"),
                )
                return self._send_json(200, {"ok": True, "sentVia": "microsoft365-graph"})
            except Exception as e:
                return self._send_json(502, {"ok": False, "error": str(e)})

        if self.path == "/api/mailbox/ensure-alias":
            addr = body.get("address", "")
            mailbox = body.get("mailbox") or DEFAULT_SENDER
            display_name = body.get("displayName") or ""
            try:
                res = ensure_alias_exo(addr, mailbox, display_name or None)
                return self._send_json(200, res)
            except Exception as e:
                return self._send_json(502, {"ok": False, "address": addr, "error": str(e)})

        if self.path == "/api/mailbox/set-photo":
            addr = (body.get("address") or "").strip().lower()
            logo_url = (body.get("logoUrl") or "").strip()
            if not addr or not logo_url:
                return self._send_json(400, {"error": "address and logoUrl required"})
            try:
                img_req = urllib.request.Request(logo_url, method="GET")
                with urllib.request.urlopen(img_req, timeout=20) as img_resp:
                    img_bytes = img_resp.read()
                    ctype = img_resp.headers.get_content_type() or "image/png"
                if ctype not in ("image/png", "image/jpeg", "image/jpg"):
                    ctype = "image/png"
                token = get_graph_token()
                filt = urllib.parse.quote(f"mail eq '{addr}' or userPrincipalName eq '{addr}'")
                lookup_url = f"https://graph.microsoft.com/v1.0/users?$filter={filt}&$select=id,userPrincipalName"
                lreq = urllib.request.Request(lookup_url, method="GET")
                lreq.add_header("Authorization", f"Bearer {token}")
                with urllib.request.urlopen(lreq, timeout=20) as lresp:
                    found = json.loads(lresp.read().decode("utf-8")).get("value") or []
                uid = found[0]["id"] if found else addr
                put_url = f"https://graph.microsoft.com/v1.0/users/{urllib.parse.quote(uid)}/photo/$value"
                preq = urllib.request.Request(put_url, data=img_bytes, method="PUT")
                preq.add_header("Authorization", f"Bearer {token}")
                preq.add_header("Content-Type", ctype)
                with urllib.request.urlopen(preq, timeout=20) as presp:
                    presp.read()
                return self._send_json(200, {"ok": True, "address": addr, "userId": uid, "bytes": len(img_bytes)})
            except Exception as e:
                return self._send_json(502, {"ok": False, "address": addr, "error": str(e)})

        if self.path == "/api/mailbox/setup-forward":
            addr = (body.get("address") or "").strip().lower()
            forward_to = (body.get("forwardTo") or "").strip().lower()
            keep_copy = bool(body.get("keepCopy", True))
            display_name = body.get("displayName") or None
            if not addr or not forward_to:
                return self._send_json(400, {"error": "address and forwardTo required"})
            try:
                ensure_alias_exo(addr, DEFAULT_SENDER, display_name)
                fwd_domain = forward_to.split("@", 1)[1] if "@" in forward_to else ""
                if fwd_domain:
                    try:
                        exo_invoke("Set-AcceptedDomain", {"Identity": fwd_domain, "DomainType": "InternalRelay"})
                    except Exception:
                        pass
                res = None
                last_err = None
                for attempt in range(4):
                    try:
                        res = exo_invoke(
                            "Set-Mailbox",
                            {
                                "Identity": addr,
                                "ForwardingSmtpAddress": f"smtp:{forward_to}",
                                "DeliverToMailboxAndForward": keep_copy,
                            },
                        )
                        last_err = None
                        break
                    except Exception as ex:
                        last_err = ex
                        time.sleep(3)
                if last_err is not None:
                    raise last_err
                return self._send_json(200, {"ok": True, "address": addr, "forwardTo": forward_to, "keepCopy": keep_copy, "exo": res})
            except Exception as e:
                return self._send_json(502, {"ok": False, "address": addr, "error": str(e)})

        if self.path == "/api/mailbox/remove-shared":
            addr = (body.get("address") or "").strip().lower()
            if not addr:
                return self._send_json(400, {"error": "address required"})
            removed = []
            try:
                rows = exo_invoke("Get-Mailbox", {"Identity": addr})
                if rows and str(rows[0].get("RecipientTypeDetails", "")).lower() == "sharedmailbox":
                    exo_invoke("Remove-Mailbox", {"Identity": addr, "Confirm": False})
                    removed.append("exo-shared-mailbox")
            except Exception:
                pass
            try:
                token = get_graph_token()
                filt = urllib.parse.quote(f"mail eq '{addr}' or userPrincipalName eq '{addr}'")
                lreq = urllib.request.Request(f"https://graph.microsoft.com/v1.0/users?$filter={filt}&$select=id,userPrincipalName", method="GET")
                lreq.add_header("Authorization", f"Bearer {token}")
                with urllib.request.urlopen(lreq, timeout=15) as lresp:
                    found = json.loads(lresp.read().decode("utf-8")).get("value") or []
                for u in found:
                    dreq = urllib.request.Request(f"https://graph.microsoft.com/v1.0/users/{urllib.parse.quote(u['id'])}", method="DELETE")
                    dreq.add_header("Authorization", f"Bearer {token}")
                    urllib.request.urlopen(dreq, timeout=15).read()
                    removed.append("graph-user")
            except Exception:
                pass
            try:
                target = DEFAULT_SENDER.strip()
                if target:
                    rows = exo_invoke("Get-Mailbox", {"Identity": target})
                    if rows:
                        addrs = list(rows[0].get("EmailAddresses") or [])
                        filtered = [e for e in addrs if e.lower() != f"smtp:{addr}"]
                        if len(filtered) != len(addrs):
                            exo_invoke("Set-Mailbox", {"Identity": target, "EmailAddresses": filtered})
                            removed.append("alias")
            except Exception:
                pass
            _exo_alias_cache.discard(addr)
            return self._send_json(200, {"ok": True, "address": addr, "removed": removed})

        return self._send_json(404, {"error": "Not found"})

    def log_message(self, format, *args):
        print(f"[HTTP] {format % args}", flush=True)


def main():
    print(f"Starting OpenInbox M365 Relay (SMTP :{SMTP_PORT}, HTTP :{HTTP_PORT})", flush=True)
    controller = Controller(
        GraphSmtpHandler(),
        hostname="0.0.0.0",
        port=SMTP_PORT,
        authenticator=authenticator,
        auth_require_tls=False,
    )
    controller.start()
    httpd = HTTPServer(("0.0.0.0", HTTP_PORT), RelayHttpHandler)
    try:
        httpd.serve_forever()
    finally:
        controller.stop()


if __name__ == "__main__":
    main()
