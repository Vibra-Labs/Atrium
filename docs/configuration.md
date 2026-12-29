# Configuration

## Environment Variables

All configuration lives in a single `.env` file. See [`.env.example`](../.env.example) for the full list.

### Required

| Variable | Description |
|---|---|
| `BETTER_AUTH_SECRET` | Random string, at least 32 characters, for signing sessions |
| `WEB_URL` | The address people open Atrium at, e.g. `https://atrium.example.com`. Used for sign-in, CORS and every link in email. See [docker.md](docker.md#public-url) |
| `DATABASE_URL` | PostgreSQL connection string. The Docker image starts its own database when this is unset |

That's all you need. Everything below is optional.

### Optional

**File storage**

| Variable | Default | Description |
|---|---|---|
| `STORAGE_PROVIDER` | `local` | File storage backend: `local`, `s3`, `minio`, `r2` |
| `UPLOAD_DIR` | `./uploads` (`/app/uploads` in the Docker images) | Local upload directory (when using local storage). In Docker, mount a volume at this path, or uploads are lost when the container is recreated |
| `S3_ENDPOINT` | -- | S3-compatible endpoint (for MinIO/R2) |
| `S3_REGION` | `us-east-1` | AWS region |
| `S3_BUCKET` | `atrium` | Bucket name |
| `S3_ACCESS_KEY` | -- | S3 access key |
| `S3_SECRET_KEY` | -- | S3 secret key |
| `MAX_FILE_SIZE_MB` | `50` | Maximum upload size in megabytes |

**Email**

| Variable | Default | Description |
|---|---|---|
| `RESEND_API_KEY` | -- | Resend API key for transactional email. When set, emails that sign someone in or change their credentials always go through it (see below) |
| `EMAIL_FROM` | `noreply@atrium.local` | Sender address for outbound email |
| `SMTP_ALLOW_PRIVATE_HOSTS` | `false` | Set to `true` to let every workspace point its SMTP settings at a private, loopback or link-local host (see below) |

Each workspace can also send through its own Resend key or SMTP server, under Settings → Email (Settings → Advanced on the hosted service).

**Which emails use them.** Sign-in links, email confirmation and password resets (self-service or issued by an admin) carry a token that lets the reader into the account, and a workspace admin could point their SMTP settings at a server they read. So these go through `RESEND_API_KEY` whenever it is set. Without it, on a self-hosted install (`BILLING_ENABLED` not `true`) they go through the operator's workspace's own settings: the instance's first workspace (the earliest created), however many other workspaces exist, so workspaces created by later signups never change this. If that workspace has no email settings of its own, or the install is hosted (`BILLING_ENABLED=true`), the email is not sent. With no such channel, "Email me a sign-in link" and one-click invites are unavailable, and nobody is asked to confirm their address before joining a workspace or adding a passkey, authenticator app or API key, since no confirmation email could arrive. **Hosted installs must set `RESEND_API_KEY`.** The links in these emails always open on `WEB_URL`, never a workspace's custom domain. Invitations, notifications, invoices and other email keep using the workspace's settings. A client's invitation email signs them in with one click when it goes out through the same channel; from a workspace with its own email settings (other than the operator's workspace above), the client is emailed a separate sign-in link after opening the invitation.

**Resend** needs only an API key. Mail always goes to Resend's public API, so it works the same on every install and needs no extra setting.

**SMTP** lets the workspace choose the host and port, so two rules apply:

- The port must be 25, 465, 587 or 2525.
- The host must resolve to a public address, checked on save and on every connection. Public providers (Gmail, Microsoft 365, Amazon SES, Postmark and so on) always qualify. A private, loopback or link-local host (a local relay, `localhost`, `10.x`, `192.168.x`) is allowed only in these cases:

| Install | Private SMTP host allowed? |
|---|---|
| Self-hosted, signups closed (`ALLOW_SIGNUPS=false`) | Yes, for every workspace |
| Self-hosted, signups open | Only the first workspace (the operator's own) |
| Hosted (`BILLING_ENABLED=true`) | No |
| Any install with `SMTP_ALLOW_PRIVATE_HOSTS=true` | Yes, for every workspace |

So an operator who points their own workspace at a mail server on their network doesn't need `SMTP_ALLOW_PRIVATE_HOSTS`. Set it only when other workspaces, created by people who signed up, should be able to use private hosts too, or on a hosted install. It exists because a private SMTP host lets the mailer reach the server's own network, which anyone who can sign up could otherwise probe.

A failed test email says only what kind of failure it was (could not connect, login rejected, TLS failed, message refused); the details are in the API log.

**Accounts and sign-in**

| Variable | Default | Description |
|---|---|---|
| `ALLOW_SIGNUPS` | `true` | Set to `false` to close public signup. People with a pending invitation can still join |
| `SECURE_COOKIES` | from the public URL | Leave unset. Cookies are `Secure` in production unless `API_URL` (or, when that is unset, `WEB_URL`) starts with `http://`. Set `true` or `false` only to force it. See [docker.md](docker.md#running-over-plain-http) |
| `BETTER_AUTH_SECRETS` | -- | Only for rotating the secret: `2:<new secret>,1:<previous secret>`, newest first, each at least 32 characters. Keep `BETTER_AUTH_SECRET` set as well |
| `FIREBASE_HOSTING` | `false` | Only behind Firebase Hosting, which drops every cookie except `__session`. Turns passkeys off |

**Database and startup**

| Variable | Default | Description |
|---|---|---|
| `DIRECT_URL` | `DATABASE_URL` | A direct connection for migrations, when `DATABASE_URL` points at a pooler such as PgBouncer |
| `SKIP_DB_MIGRATE` | `false` | Docker only. Set to `true` to apply migrations yourself. See [docker.md](docker.md#database-migrations) |
| `ATRIUM_ACCEPT_DATA_LOSS` | `false` | Docker only, for one start. Lets the one-time upgrade of an install from before migrations drop columns or tables that hold data. Back up first. See [docker.md](docker.md#database-migrations) |

**Integrations**

| Variable | Default | Description |
|---|---|---|
| `INTEGRATIONS_ALLOW_PRIVATE_URLS` | `false` | Set to `true` to let every workspace send webhooks to private, loopback or link-local addresses, such as n8n on your network, and over plain `http://` in production. Doesn't affect SMTP, which has its own setting above |

**Payments, analytics and error reporting**

| Variables | See |
|---|---|
| `STRIPE_CONNECT_CLIENT_ID`, `STRIPE_CONNECT_WEBHOOK_SECRET`, `STRIPE_CURRENCY` | [stripe.md](stripe.md) |
| `ATRIUM_TRACKERS`, `SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN` | [telemetry.md](telemetry.md) |

**Rate limits**

The defaults suit normal use. They are settings mainly so test runs can raise them.

| Variable | Default | Description |
|---|---|---|
| `THROTTLE_LIMIT` | `100` | Requests per minute per IP address, for routes without a limit of their own |
| `SIGNUP_THROTTLE_LIMIT` | `5` | Signups per minute per IP address |

**Hosted service only**

Self-hosted installs don't need these. `BILLING_ENABLED` and the Reddit variables are under "Other" below.

| Variable | Default | Description |
|---|---|---|
| `TRIAL_DAYS` | `14` | Days of Pro a new workspace gets when billing is on. `0` turns the trial off |
| `STRIPE_MODE` | `test` | `live` reads the `STRIPE_LIVE_*` variables, anything else reads `STRIPE_TEST_*` |
| `STRIPE_TEST_*`, `STRIPE_LIVE_*` | -- | `SECRET_KEY`, `WEBHOOK_SECRET`, `PRO_PRICE_ID`, `PRO_YEARLY_PRICE_ID` and `LIFETIME_PRICE_ID` for each mode. `SECRET_KEY` is also needed for [Stripe Connect](stripe.md) on a self-hosted install |
| `SENTRY_ENABLED` | `false` | Always reports errors and skips the consent banner. See [telemetry.md](telemetry.md) |

**Demo instance only**

`DEMO_MODE` and the other `DEMO_*` variables are for a throwaway public demo. `DEMO_MODE` permits anonymous sign-in, so never set it on an instance with real workspaces. See [demo.md](demo.md).

**Other**

| Variable | Default | Description |
|---|---|---|
| `GOOGLE_CLIENT_ID` | -- | Turns on "Continue with Google" together with `GOOGLE_CLIENT_SECRET`. Off unless both are set: no button, no request to Google. See [Google sign-in](#google-sign-in) |
| `GOOGLE_CLIENT_SECRET` | -- | The secret of your Google OAuth client |
| `MCP_OAUTH_ENABLED` | `true` | Allow MCP clients to connect by signing in (OAuth). Requires a public HTTPS URL. API keys work regardless |
| `BILLING_ENABLED` | -- | Set to `true` to enable billing/plan gates, the Pro trial, trial emails and in-app plan offers (hosted only). Leave unset on self-hosted installs |
| `REDDIT_ADS_ACCOUNT_ID` | -- | Reddit pixel id (`a2_...`), shown in Events Manager. With `REDDIT_CONVERSIONS_TOKEN`, reports signups from Reddit, and the plans those workspaces buy, to Reddit's Conversions API (hosted only). See [telemetry.md](telemetry.md) |
| `REDDIT_CONVERSIONS_TOKEN` | -- | Reddit Conversions API access token |
| `LOG_LEVEL` | `info` | Pino log level |
| `TRUSTED_PROXIES` | -- | Docker image only. Proxies in front of the container whose `X-Forwarded-For` Caddy should believe: comma-separated CIDRs, or `private_ranges`. See [Client IP addresses](#client-ip-addresses) |
| `TRUST_PROXY` | `1` | How many proxies directly in front of the API to trust (a number), or a comma-separated list of their addresses. Leave at `1` in the Docker image. See [Client IP addresses](#client-ip-addresses) |

#### Client IP addresses

Per-IP rate limits (sign-in, failed API keys, magic links, OAuth client registration) need the real client address. Atrium only believes `X-Forwarded-For` from proxies you name, so a client can't pick its own address to dodge them.

**Docker image.** Caddy in the image is the API's only proxy, so `TRUST_PROXY` stays at `1`. Tell Caddy which proxies sit in front of the container with `TRUSTED_PROXIES`:

| Setup | `TRUSTED_PROXIES` |
|---|---|
| Container reached directly | Leave unset |
| One reverse proxy or tunnel in front, on the same Docker network or the same machine (Coolify, Traefik, Nginx Proxy Manager, Caddy, `cloudflared`) | The subnet of the Docker network it reaches Atrium through, e.g. `172.18.0.0/16` (`docker network inspect <network>` shows it) |
| A Cloudflare Tunnel in front of your own reverse proxy | The same subnet, plus a change to that proxy. See [Tunnel plus your own reverse proxy](#tunnel-plus-your-own-reverse-proxy) |
| Cloudflare proxying straight to the container | [Cloudflare's IP ranges](https://www.cloudflare.com/ips/), comma-separated |
| Cloudflare (no tunnel) in front of a reverse proxy | The proxy's subnet plus Cloudflare's ranges, and have the reverse proxy trust Cloudflare too (Traefik: `forwardedHeaders.trustedIPs`) |

Separate several addresses with commas, e.g. `TRUSTED_PROXIES="172.18.0.0/16, 10.0.0.0/8"`. Spaces work too. **On 1.19.0 to 1.21.0, use spaces only:** a comma stops the container from starting.

Unset, every request appears to come from whatever connected to the container. Behind a proxy that means all visitors share one rate-limit bucket.

Trust only addresses that can't be reached by the public directly. Connections to a published port can arrive from the Docker bridge gateway (Docker Desktop, rootless Docker, IPv6), so trusting that subnet or `private_ranges` lets anyone who reaches the port choose their own address. Behind a proxy, publish the port on loopback only (`"127.0.0.1:8080:8080"`) or not at all.

##### Tunnel plus your own reverse proxy

You usually don't need both. Cloudflare already handles HTTPS, so the simplest setup points the tunnel straight at Atrium's port 8080 and sets `TRUSTED_PROXIES` to the Docker subnet.

If you keep your own proxy between them, for example because it serves other sites, that proxy has to trust `cloudflared` and pass the visitor's address on. Cloudflare's IP ranges don't help here: the connection comes from `cloudflared` on your side, not from Cloudflare's network. With Caddy:

```text
{
	servers {
		trusted_proxies static private_ranges
		trusted_proxies_strict
	}
}

portal.example.com {
	reverse_proxy 127.0.0.1:8080 {
		header_up X-Forwarded-For {client_ip}
	}
}
```

Keep your existing site address and upstream; the `servers` block and the `header_up` line are the additions. `private_ranges` is only safe when nothing but the tunnel can reach that proxy. Otherwise list `cloudflared`'s own address.

**Split deployment** (`api.Dockerfile`, no Caddy). Set `TRUST_PROXY` to the number of proxies in front of the API: `1` for one reverse proxy, `2` for Cloudflare plus a reverse proxy. Or list their addresses (`TRUST_PROXY="loopback, 10.0.0.0/8"`). `TRUST_PROXY=true`, the old behaviour, trusts any `X-Forwarded-For` a client sends.

> **Upgrading from v1.3 or earlier?** `BETTER_AUTH_URL` has been renamed to `API_URL`. The old name still works as a fallback but will be removed in a future release.

### Google sign-in

Optional. To offer "Continue with Google" on the login, signup and invitation pages:

1. In Google Cloud Console, create an OAuth client of type **Web application** in your own project.
2. Add the authorized redirect URI `<API_URL>/api/auth/callback/google`, for example `https://portal.example.com/api/auth/callback/google`.
3. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` and restart.

A new Google user names their workspace in one step and gets the same setup as an email signup. With `ALLOW_SIGNUPS=false`, only invited addresses can sign up with Google, and an invitation is accepted only by the Google account with the invited email. Google signs a user in to an existing account only when Google vouches for the address: a Gmail address, or an account in a Google Workspace. If that account's email was never confirmed, signing in with Google confirms it and removes the password and every other way in set up before, since someone else may have registered the address. The user can set a new password in their settings. A personal Google account made on another domain (say `alice@agency.com`) can outlive the mailbox, so it never links to an existing account, and a new account made with it starts with its email unconfirmed. A user with two-factor still enters their code after signing in with Google. Atrium asks Google only who the user is. It keeps one thing from Google, the refresh token, encrypted with the auth secret, and uses it once a day only to ask whether the Google account still stands: when Google says it was deleted or suspended, or the user removed Atrium's access, that user is signed out everywhere and the Google link is removed (their other sign-in methods still work). Removing the Google link also revokes Atrium's access at Google.

### Required for split deployments

The Docker image runs the web app and API in one container and sets these for you. If you run them separately (`docker/web.Dockerfile` and `docker/api.Dockerfile`, or on different servers), set all three:

| Variable | Set on | Example | Description |
|---|---|---|---|
| `API_URL` | API | `https://api.example.com` | The API's public address, used in sign-in, OAuth, Stripe webhook and email logo links |
| `INTERNAL_API_URL` | Web | `http://atrium-api:3001` | The API's private address, used when the web app renders pages. Never sent to browsers. The web app refuses to start without it |
| `NEXT_PUBLIC_API_URL` | Web, at build time | `https://api.example.com` | The address browsers use. Leave empty when the API is on the same origin as the app |

## Storage Providers

Set `STORAGE_PROVIDER` in your `.env`:

- **`local`** -- Files saved to `UPLOAD_DIR`. Default for development.
- **`s3`** -- Amazon S3. Set `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, and `S3_REGION`.
- **`minio`** -- Self-hosted S3-compatible storage. Set `S3_ENDPOINT` and credentials.
- **`r2`** -- Cloudflare R2. Set `S3_ENDPOINT`, `S3_BUCKET`, and credentials.
