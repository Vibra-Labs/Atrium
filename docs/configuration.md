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

Each workspace can also send through its own Resend key or SMTP server, under Settings → General.

**Which emails use them.** Sign-in links, email confirmation and password resets (self-service or issued by an admin) carry a token that lets the reader into the account, and a workspace admin could point their SMTP settings at a server they read. So these go through `RESEND_API_KEY` whenever it is set. Without it, on a self-hosted install (`BILLING_ENABLED` not `true`) they go through the operator's workspace's own settings: the instance's first workspace (the earliest created), however many other workspaces exist, so workspaces created by later signups never change this. If that workspace has no email settings of its own, or the install is hosted (`BILLING_ENABLED=true`), the email is not sent. With no such channel, "Email me a sign-in link" and one-click invites are unavailable, and nobody is asked to confirm their address before joining a workspace or adding a passkey, authenticator app or API key, since no confirmation email could arrive. **Hosted installs must set `RESEND_API_KEY`.** The links in these emails always open on `WEB_URL`, never a workspace's custom domain. Invitations, notifications, invoices and other email keep using the workspace's settings.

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

**Other**

| Variable | Default | Description |
|---|---|---|
| `GOOGLE_CLIENT_ID` | -- | Turns on "Continue with Google" together with `GOOGLE_CLIENT_SECRET`. Off unless both are set: no button, no request to Google. See [Google sign-in](#google-sign-in) |
| `GOOGLE_CLIENT_SECRET` | -- | The secret of your Google OAuth client |
| `MCP_OAUTH_ENABLED` | `true` | Allow MCP clients to connect by signing in (OAuth). Requires a public HTTPS URL. API keys work regardless |
| `BILLING_ENABLED` | -- | Set to `true` to enable billing/plan gates, the Pro trial, trial emails and in-app plan offers (hosted only). Leave unset on self-hosted installs |
| `REDDIT_ADS_ACCOUNT_ID` | -- | Reddit Ads account id (`a2_...`). With `REDDIT_CONVERSIONS_TOKEN`, reports signups from Reddit to Reddit's Conversions API (hosted only). See [telemetry.md](telemetry.md) |
| `REDDIT_CONVERSIONS_TOKEN` | -- | Reddit Conversions API access token |
| `REDDIT_CONVERSIONS_TEST_MODE` | `false` | Set to `true` to send Reddit conversions as test events |
| `LOG_LEVEL` | `info` | Pino log level |
| `TRUSTED_PROXIES` | -- | Docker image only. Proxies in front of the container whose `X-Forwarded-For` Caddy should believe: space-separated CIDRs, or `private_ranges`. See [Client IP addresses](#client-ip-addresses) |
| `TRUST_PROXY` | `1` | How many proxies directly in front of the API to trust (a number), or a comma-separated list of their addresses. Leave at `1` in the Docker image. See [Client IP addresses](#client-ip-addresses) |

#### Client IP addresses

Per-IP rate limits (sign-in, failed API keys, magic links, OAuth client registration) need the real client address. Atrium only believes `X-Forwarded-For` from proxies you name, so a client can't pick its own address to dodge them.

**Docker image.** Caddy in the image is the API's only proxy, so `TRUST_PROXY` stays at `1`. Tell Caddy which proxies sit in front of the container with `TRUSTED_PROXIES`:

| Setup | `TRUSTED_PROXIES` |
|---|---|
| Container reached directly | Leave unset |
| A reverse proxy or tunnel on the same Docker network (Coolify, Traefik, Nginx Proxy Manager, `cloudflared`) | That network's subnet, e.g. `172.18.0.0/16` (`docker network inspect <network>` shows it) |
| Cloudflare proxying straight to the container | [Cloudflare's IP ranges](https://www.cloudflare.com/ips/), space-separated |
| Cloudflare in front of a reverse proxy | The proxy's subnet plus Cloudflare's ranges, and have the reverse proxy trust Cloudflare too (Traefik: `forwardedHeaders.trustedIPs`) |

Unset, every request appears to come from whatever connected to the container. Behind a proxy that means all visitors share one rate-limit bucket.

Trust only addresses that can't be reached by the public directly. Connections to a published port can arrive from the Docker bridge gateway (Docker Desktop, rootless Docker, IPv6), so trusting that subnet or `private_ranges` lets anyone who reaches the port choose their own address. Behind a proxy, publish the port on loopback only (`"127.0.0.1:8080:8080"`) or not at all.

**Split deployment** (`api.Dockerfile`, no Caddy). Set `TRUST_PROXY` to the number of proxies in front of the API: `1` for one reverse proxy, `2` for Cloudflare plus a reverse proxy. Or list their addresses (`TRUST_PROXY="loopback, 10.0.0.0/8"`). `TRUST_PROXY=true`, the old behaviour, trusts any `X-Forwarded-For` a client sends.

> **Upgrading from v1.3 or earlier?** `BETTER_AUTH_URL` has been renamed to `API_URL`. The old name still works as a fallback but will be removed in a future release.

### Google sign-in

Optional. To offer "Continue with Google" on the login, signup and invitation pages:

1. In Google Cloud Console, create an OAuth client of type **Web application** in your own project.
2. Add the authorized redirect URI `<API_URL>/api/auth/callback/google`, for example `https://portal.example.com/api/auth/callback/google`.
3. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` and restart.

A new Google user names their workspace in one step and gets the same setup as an email signup. With `ALLOW_SIGNUPS=false`, only invited addresses can sign up with Google, and an invitation is accepted only by the Google account with the invited email. Google signs a user in to an existing account only when the account's email was already confirmed and Google vouches for the address: a Gmail address, or an account in a Google Workspace. A personal Google account made on another domain (say `alice@agency.com`) can outlive the mailbox, so it never links to an existing account, and a new account made with it starts with its email unconfirmed. A user with two-factor still enters their code after signing in with Google. Atrium asks Google only who the user is. It keeps one thing from Google, the refresh token, encrypted with the auth secret, and uses it once a day only to ask whether the Google account still stands: when Google says it was deleted or suspended, or the user removed Atrium's access, that user is signed out everywhere and the Google link is removed (their other sign-in methods still work). Removing the Google link also revokes Atrium's access at Google.

### Single sign-on (OIDC)

Owners and admins can sign in with their company's identity provider (Okta, Microsoft Entra ID, Google Workspace, Authentik, Keycloak, or any OpenID Connect provider). No environment variables are needed. On hosted Atrium it's a Pro feature; a self-hosted install always has it. The workspace owner sets it up in **Settings → Security → Single sign-on**:

1. At the identity provider, create an OIDC web app and add the redirect URI the settings page shows (`<API_URL>/api/auth/sso/callback/ws-<workspace id>`).
2. Enter the issuer URL, client ID, client secret and the company's email domain, and save. Atrium checks the provider's discovery document.
3. Add the TXT record shown (`_atrium-verify.<domain>`) at your DNS provider and click **Check record**. Nobody can sign in with SSO until the domain is verified.

A domain belongs to one workspace at a time. If another workspace already uses it, saving shows the TXT record to add; once it's in DNS, saving again moves the domain to your workspace (the other workspace's SSO setup is removed).

People sign in at `/sso` (linked from the login page) with their work email. SSO signs in only existing owners and admins whose address is on the verified domain; clients keep their usual sign-in. A sign-in is refused when the provider says it hasn't verified the address (`email_verified: false`). After someone's first SSO sign-in, their Atrium account answers only to that same person at the identity provider (its `sub`), even if someone else there takes over the address. Optionally, name a group (and the ID-token claim that lists groups, `groups` by default): people in it become admins the first time they sign in (unless an Atrium account with that address never confirmed its email), and an admin added this way loses access at their next SSO sign-in after leaving the group; remove them from the team to cut them off at once. **Require admins to sign in with SSO** sends admins who signed in another way, or through another workspace's SSO, to `/sso`. Admins whose address isn't on the domain can't meet it; owners can always use their password, so the workspace can't be locked out.

Limits: the identity provider must be reachable on a public address. The client secret is stored in the database unencrypted, like other provider settings. Removing someone at the identity provider doesn't end an Atrium session they already have; remove them from the team in Atrium too. SSO isn't offered on a workspace's custom domain, and it doesn't count as Atrium's second factor. SAML isn't supported yet.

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
