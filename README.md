# OpenInbox — Hosting & Infrastructure Documentation

Production deployment and self-hosting configuration for **OpenInbox** on `mail.mahirshah.dev`.

---

## 1. Live Deployment & Hostnames

| Resource | URL / Endpoint | Status |
| :--- | :--- | :--- |
| **Custom Domain (Primary)** | [https://mail.mahirshah.dev](https://mail.mahirshah.dev) | Active (SSL Managed by Cloudflare) |
| **Workers Subdomain** | [https://openinbox.mahir-shah-sd.workers.dev](https://openinbox.mahir-shah-sd.workers.dev) | Active |
| **Upstream Source** | [sums001/OpenInbox](https://github.com/sums001/OpenInbox) | MIT License |
| **Instance Repository** | [MahirShah07/OpenInbox](https://github.com/MahirShah07/OpenInbox) | Fork / Instance Host |

---

## 2. Master Recovery Key (`ENCRYPTION_KEY`)

> [!IMPORTANT]
> The recovery key is the master encryption key for this deployment. It encrypts all stored Cloudflare tokens and session state, and is the sole recovery mechanism if password reset is required.

```text
fd11269b2296ba939a8e5040b876db85b6ef75629bd7cf605733b7db2f5c6e04
```

* Backed up locally in [openinbox-recovery-key.txt](openinbox-recovery-key.txt).
* Vault backup in `Designer/ENV Config.md`.

---

## 3. Cloudflare Infrastructure & Bindings

| Parameter | Configuration Value | Notes |
| :--- | :--- | :--- |
| **Cloudflare Account ID** | `1198f3ee1c62905e78811a5b56216259` | Account: `mahirshah.dev` |
| **Zone Name** | `mahirshah.dev` | Zone ID: `7b360f2b24d02dfdb59f5a197197305e` |
| **Cloudflare API Token** | `CLOUDFLARE_API_TOKEN` (Backed up in `Designer/ENV Config.md`) | Scoped for DNS, Email Routing, and Worker scripts |
| **Worker Script Name** | `openinbox` | Compatibility date: `2026-10-01` |
| **D1 Database Binding** | `DB` | Database name: `openinbox` |
| **D1 Database ID** | `51ba4560-0489-42b3-93cd-2beaa95dec7b` | Cloudflare D1 SQL |
| **Scheduled Triggers** | `* * * * *` (Tasks / retries)<br>`17 3 * * *` (Daily cleanup) | Configured in `wrangler.jsonc` |

---

## 4. Mail Routing & Outbound Providers

### Inbound Mail
* **Engine**: Cloudflare Email Routing → Worker `email()` event handler.
* **DNS Records**: Configured automatically on `mahirshah.dev` (MX, SPF, and DKIM).

### Outbound Sending (Brevo)
OpenInbox routes outbound mail through Brevo:
* **Option A — Brevo API (Recommended)**:
  * In OpenInbox Admin: **Admin → Integrations → Add Provider → Brevo**.
  * Enter your Brevo API key (`xkeysib-...`).
* **Option B — Brevo SMTP Relay**:
  * **SMTP Host**: `smtp-relay.brevo.com`
  * **SMTP Port**: `587` (STARTTLS) or `465` (Implicit TLS) *(Port 25 is blocked by Workers sockets)*
  * **Username**: Your Brevo login email
  * **Password**: Your Brevo Master SMTP key

---

## 5. Deployment & Maintenance Commands

### Prerequisites
* Node.js `>= 22.18` (v24 LTS recommended)
* npm `>= 10.x`

### Build & Deploy
```bash
# Install dependencies
npm install

# Build static SPA assets and Worker bundle
npm run build

# Deploy to Cloudflare Workers with D1 binding
CLOUDFLARE_API_TOKEN="<YOUR_CLOUDFLARE_API_TOKEN>" \
CLOUDFLARE_ACCOUNT_ID="1198f3ee1c62905e78811a5b56216259" \
npx wrangler deploy
```

### Database Migrations
Migrations run automatically on Worker startup (`src/worker/db/migrate.ts`). To apply manually:
```bash
# Apply migrations to remote D1
npx wrangler d1 migrations apply DB --remote --config wrangler.jsonc

# Apply migrations to local dev D1
npx wrangler d1 migrations apply DB --local --config wrangler.jsonc
```

---

## 6. Upstream Synchronization

To pull new releases and improvements from the upstream project:

1. Navigate to **Actions** → **Sync upstream** in your repository.
2. Click **Run workflow**.
3. Cloudflare will automatically redeploy the new build, and the Worker will execute any pending database migrations.
