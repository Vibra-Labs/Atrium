# Changelog

All notable changes to Atrium will be documented in this file.

## [Unreleased]

### Added

- **Who did it, in webhook payloads** — `actor` gains a `role` (`owner`, `admin` or `client`; portal clients are reported as `client`). The actor is now filled in for `project.update_posted`, `task.created`, `task.status_changed`, `task.assigned` and `client_request.created`, so Slack and Discord messages name who posted an update or moved a task. Changes made through the MCP server or an API key are attributed to the key's owner. ([#130](https://github.com/Vibra-Labs/Atrium/issues/130))
- **Record ids in webhook payloads** — `project.update_posted` carries `data.updateId`; `comment.created` carries `data.commentId` and `data.targetId`; `task.created`, `task.assigned` and `client_request.created` carry `data.taskId`. Nothing existing is renamed or removed.
- **Active sessions** — Staff and portal clients can see the browsers signed in to their account (device, IP address, last active) and sign out one or all of the others. A signed-out browser stops working on its next request.
- **Install Atrium as an app** — Staff and clients can add Atrium to their Home Screen or desktop. On a workspace's own domain, the app icon is drawn from the workspace's logo or initial. There's an offline page, and on iPhone the app explains how to turn on push notifications and that sign-in links open in Safari. A single-workspace instance shows signed-out visitors nothing of its own, not even its name, until it sets a logo or a brand color.
- **Signup plan and referrer** — A new workspace's signup attribution also records the `plan` from the signup link and the site the visitor came from (its origin only). A plan or referrer alone doesn't replace remembered campaign params.
- **Workspace currency** — Owners and admins can choose the workspace's currency in Settings → Billing, without setting `STRIPE_CURRENCY`. It applies to new invoices; existing invoices keep theirs. Totals only add invoices in the current currency and note how many they leave out. The list holds the currencies Stripe can charge in. Bank transfer (ACH) is offered only on USD invoices.
- **Rename projects** — Owners and admins can rename an active project with the pencil next to its title. Archived projects can't be renamed. ([#163](https://github.com/Vibra-Labs/Atrium/issues/163))
- **Sample project** — New workspaces start with a sample project, "Website Redesign", with tasks, a decision, a file, an update and a draft invoice (INV-0000), so a new owner can try View as client before setting anything up. It's tagged Sample until a client is added or its invoice is sent, and the Monday digest skips it meanwhile. Owners can delete it from its banner; that removes its seeded draft invoice but keeps any invoice they added. The first real invoice is still INV-0001.
- **Getting started checklist** — Workspaces under 30 days old get a checklist on the dashboard: create a project, invite a client, share a file or update, and add branding. Owners who haven't invited a client two days after signup get one reminder email, unless they've turned off both weekly emails.

### Changed

- **Demo reset warning** — The public demo now announces a reset 30 seconds before it runs. The demo banner counts down the seconds, then reloads onto the fresh workspace, so visitors no longer watch their work disappear without notice.
- **Versioned database migrations** — The schema is now applied with Prisma Migrate (`prisma migrate deploy`) instead of `prisma db push`, so an upgrade only runs the SQL committed with it and can no longer drop data by inference. See [docs/docker.md](docs/docker.md#database-migrations).
- **Supabase row-level security is automatic** — Every start now enables row-level security and revokes `anon`/`authenticated` access on every table in the `public` schema whenever the database has Supabase's roles, including tables a release adds. `SUPABASE=true` is no longer needed (setting it still makes a missing role an error).
- **Sign-in emails use one trusted channel** — Sign-in links, email confirmations and password resets go only through the server's `RESEND_API_KEY`. On a self-hosted install without one, they go through the first workspace's own email settings. They never go through another workspace's mail settings. Links in these emails always point at `WEB_URL`. Hosted installs must set `RESEND_API_KEY`.
- **A confirmed email is required for more** — When email can be sent, accepting an invite, adding a passkey or authenticator app, and creating an API key need a confirmed email. The first time someone proves they own an email (with a magic link, a password reset, or a confirmation link opened in another browser), earlier passwords, sessions, passkeys, authenticator apps, API keys and MCP grants on that account are removed.
- **Admin password resets are stricter** — An admin can't reset the password of someone who belongs to, or is invited to, another workspace. When email works, the reset link is emailed instead of shown.
- **Workspace SMTP is limited** — Only ports 25, 465, 587 and 2525 are accepted. A test email reports what kind of failure happened, never the mail server's reply. SMTP hosts must resolve to a public address unless `SMTP_ALLOW_PRIVATE_HOSTS=true`, or on a self-hosted install with closed signups or for its first workspace. Workspace Resend keys are unaffected.
- **Custom domains need a DNS TXT record** — A domain is only verified once its TXT record is found.
- **Hosted email settings** — On hosted Atrium, settings say email is already set up and keep the workspace's own mail settings out of the way.
- **White-label tab title and home page** — On a workspace's verified custom domain, the browser tab shows the workspace's name and icon instead of Atrium's, and the home page sends visitors to sign-in. The home page also goes to sign-in when `ALLOW_SIGNUPS=false`. With signups off, the signup page names the workspace on its own domain instead of "this Atrium instance". ([#166](https://github.com/Vibra-Labs/Atrium/issues/166))
- **Project names can't be blank** — Project names are trimmed, and an empty one is rejected.

### Fixed

- **Invoices keep their currency** — Each invoice now records the currency it was created in. Changing `STRIPE_CURRENCY` no longer relabels or recharges existing invoices: the dashboard, client portal, PDF, emails, contact timeline and Stripe checkout all use the invoice's own currency. Invoices that already exist are given the current `STRIPE_CURRENCY` the first time the new version starts, so upgrade before changing the currency.
- **Zero- and three-decimal currencies charge the right amount** — With `STRIPE_CURRENCY` set to a currency like `jpy` or `krw`, Stripe charged 100 times the invoice total; with `kwd`, `bhd`, `jod`, `omr` or `tnd`, it charged a tenth. Amounts are now converted to the unit Stripe expects, and payment links created before this fix are replaced the next time a client opens them. Invoice amounts in currencies without a minor unit are entered in whole units.
- **One payment link per invoice** — Two Pay clicks at the same moment, or Stripe's notice that an old payment link expired arriving at the wrong time, could leave an invoice with two payable checkout links, so a client could pay it twice. Only one link is now ever handed out.
- **Edits to a project archived mid-edit** — An edit that lands just after the project is archived is refused instead of saved.

### Security

- Closed account-takeover paths found in a private security advisory and its retest.
- Uploaded files are served with allow-listed types, `nosniff` and a sandboxing CSP.
- Fixed an open redirect after a credentials reset.
- Tokens are removed from request logs. Request bodies, Referer headers and URL paths are no longer sent to Sentry.
- Outbound webhook and link-preview requests are pinned to the address that was checked, and honour timeouts.
- The API refuses to start with the shipped placeholder auth secrets. `BETTER_AUTH_SECRETS` allows rotating the secret.
- Bank-debit payments are marked paid only once Stripe confirms them.
- The bundled Caddyfile no longer rewrites `Origin`.
- A client can no longer choose its own IP with `X-Forwarded-For` to dodge per-IP rate limits. The API trusts one proxy by default (`TRUST_PROXY`), and Caddy in the Docker image reads forwarded addresses only from `TRUSTED_PROXIES`.
- The Docker image no longer prints the database username and password at startup when `DATABASE_URL` points at an external database (including the standard `docker-compose.yml`). If you have shared startup logs from an earlier version (in an issue, a chat, or a log service), change your database password.

### Upgrading

**Behind a reverse proxy, Cloudflare or a tunnel?** Set `TRUSTED_PROXIES` to your proxy's addresses (for example its Docker network subnet behind Coolify or Traefik), or every visitor shares one rate-limit bucket. Split deployments that trusted every proxy before should set `TRUST_PROXY` to their hop count. See [Client IP addresses](docs/configuration.md#client-ip-addresses).

The first start of this version upgrades an existing database once: data in columns left over from old releases is moved to its new home, the schema is brought up to date without dropping anything that holds data, and the database is marked as migrated. If something would be dropped, the container exits and says what; back up, then pin your previous version or start once with `ATRIUM_ACCEPT_DATA_LOSS=true`. `SKIP_DB_PUSH` is now `SKIP_DB_MIGRATE` (the old name still works); if you apply the schema yourself, see the docs above.

Workspaces whose SMTP settings use a port other than 25, 465, 587 or 2525, or a private host they're no longer allowed to use, stop sending email until the settings are changed, or until `SMTP_ALLOW_PRIVATE_HOSTS=true` is set for private hosts. Hosted installs need `RESEND_API_KEY` for sign-in emails.

## [1.17.0] — 2026-12-07

### Added

- **Client intake forms** — Send a project's clients a questionnaire and get their answers in Atrium. Owners and admins build a form on the project's Forms tab, with short answer, paragraph, choice, date and file upload questions, and can mark questions optional. Available on every plan.
- **Form templates** — Save forms you send often in Settings → Form templates, then start a project's form from one and tailor it for that client.
- **A guided form for clients** — Clients answer one question at a time on a full-screen page, linked from the project page and the email. A draft survives a refresh, and uploads show their progress. Clients can change their answers until the project is archived, and are warned if someone else changed an answer in the meantime.
- **Answers and history** — See each client's answers, download uploaded files, and look back through earlier answers after a client changes them.
- **Notifications for forms** — Clients are emailed and notified when a form is waiting. Your team is notified in-app and by push when a form is answered or changed, and Slack, Discord and signed webhooks receive new `form.sent` and `form.submitted` events.

### Changed

- Forms are hidden on open potential contracts, and archived projects don't accept answers.

### Upgrading

New tables (`project_form`, `form_template`, `form_answer_revision`) and a defaulted `formUpload` column on files are created by `prisma db push`, which the Docker image runs on start. Nothing existing is changed.

## [1.16.2] — 2026-12-07

### Added

- **Repeating invoices** — An itemized invoice can repeat weekly, monthly, quarterly or yearly, for retainers and other regular work. Each period Atrium issues a copy with the same items, project, notes and payment terms. Pick the date of the next invoice, and copies stay on that day of the month, so an invoice set for the 31st stays at month-end. A copy can be sent to the project's clients automatically or left as a draft; when it's left as a draft, or can't be sent, owners and admins are told a draft is waiting. Cancel the invoice or choose "Stop repeating" to end the schedule.

### Fixed

- **Uploads in Docker now survive recreating the container (#133).** The images saved local uploads to `/app/apps/api/uploads`, inside the container, rather than the `/app/uploads` volume, so files were lost on every update or recreate. The images now set `UPLOAD_DIR=/app/uploads`. If you use local storage, follow the upgrade step below **before** you pull.
- **Stripe webhooks work again (#132).** Under Bun, which the Docker image runs on, every Stripe event was rejected as having a bad signature, even correctly signed ones. Invoices paid online were never marked paid, went overdue and kept their Pay button, so a client could pay twice. Both the billing and the Connect webhooks now verify events correctly.
- **Portal quick reply (#129).** A client's reply from the project page was refused by the API. It now posts, shows up at the top of the feed even from a later page, and is sent only once on a fast double Enter. Text typed while the reply is sending is kept, and pressing Enter to confirm a word in a Japanese, Chinese or Korean keyboard no longer sends the reply early.
- **Self-hosted installs no longer send browser errors to Atrium's Sentry (#131).** The published image was built with error reporting switched on, so browser errors from staff and portal clients on every self-hosted install went to the hosted Sentry project, whatever the consent banner or the Error Reporting setting said. Self-hosted owners also never saw the consent banner. Reporting is now decided when the server starts, and stays off until the owner opts in.

### Changed

- **Always-on error reporting is set at runtime with `SENTRY_ENABLED=true`.** It replaces `NEXT_PUBLIC_SENTRY_ENABLED`, which only took effect at build time and has been removed. Only hosted deployments need it; self-hosted installs leave it unset.

### Upgrading

- **Local storage in Docker:** copy your files into the volume while the old container is still running, then pull the new image:

  ```bash
  docker compose exec atrium sh -c 'cp -a /app/apps/api/uploads/. /app/uploads/'
  ```

  Files uploaded before your last update or recreate are already gone. Installs that set `UPLOAD_DIR` themselves, or use S3, MinIO or R2, are not affected. See [docs/docker.md](docs/docker.md#upgrading-from-1161-or-earlier-with-local-storage).
- **If you set `NEXT_PUBLIC_SENTRY_ENABLED=true`**, set `SENTRY_ENABLED=true` instead.
- New invoice columns for repeating invoices are created by `prisma db push`, which the Docker image runs on start.

## [1.16.0] — 2026-11-19

### Added

- **Public demo workspace** — Anyone can click into a working Atrium with no account, as the agency owner or as one of their portal clients. The demo is a seeded workspace (Northwind Studio) with projects, updates, tasks, contacts, one paid and one outstanding invoice, a signed contract and a pending quote already in it, pinned to the Pro plan so nothing in it is hidden behind a limit. It restores itself every 30 minutes, skipping a window after someone has been using it so a reset never lands mid-click. Off unless `DEMO_MODE=true`, and intended only for a throwaway deployment with its own database — see [docs/demo.md](docs/demo.md).
- **The demo refuses what it cannot undo** — Inside the demo workspace, and only there, writes are allowed on an explicit list of the paths the demo exists to show; anything else is refused with an explanation rather than failing oddly. Uploads are turned away by shape — any `multipart/form-data` request, whatever its path — because what a stranger uploads would sit on your infrastructure. Outbound email to any `@demo.invalid` address is dropped in the mail service, so scheduled tasks nobody sees cannot spend your domain's sending reputation on addresses that bounce.
- **A banner on every demo page** — Says this is a demo, counts down to the next reset, and links back to the real app. A failed entry lands on a page that explains itself and offers another try, instead of the raw error that a top-level form navigation would otherwise paint across the first thing a visitor sees.

### Changed

- **Turning the demo on takes one variable.** `DEMO_MODE=true` is the whole configuration. The workspace slug and the two demo addresses now default to exactly what `bun run db:seed:demo` writes, so there is no half-enabled state: previously three further variables were required, and getting them wrong produced a 404 identical to leaving the demo off, with nothing in the logs to tell the two apart. They remain available as overrides.

### Security

- **Demo entry requires membership of the demo workspace, and `@demo.invalid` cannot be registered.** Signing a visitor in used to need only that *some* account held the configured demo address, while the fence that restricts what a demo visitor can do applies only to the workspace whose slug is `DEMO_ORG_SLUG`. An account registered on that address before the workspace was seeded would therefore have received every demo visitor into a workspace nothing fenced and no reset restored. Entry now requires the demo workspace to exist and the address to be a member of it, and the whole `@demo.invalid` domain is refused at signup on every instance, whether or not public signup is open and whether or not demo mode is on.
- **A demo address must be one nobody really uses.** Demo mode signs visitors in to the configured addresses with no password, so an address pointing at a real administrator would let anyone in as them. Both must end in `@demo.invalid`. An override outside that domain now stops the API at startup, naming the variable, rather than being quietly ignored.
- **Never turn demo mode on for an instance holding real workspaces.** It permits anonymous sign-in, and its reset truncates a workspace every 30 minutes. Session cookies are per host, so on a shared host a signed-in customer who entered the demo would have their own session replaced. It needs its own deployment and its own database.

### Upgrading

No schema changes. `DEMO_MODE` defaults to off, so an existing install is unaffected and every demo route answers 404 exactly as if it did not exist.

## [1.15.0] — 2026-11-12

### Added

- **Two-factor authentication** — Turn on an authenticator app in Settings → Security, on every plan. Ten recovery codes are saved before it turns on, the page shows how many are left, and "Trust this device for 30 days" skips the code after a password. Clients can turn it on too.
- **Passkeys** — Owners and admins can add passkeys in Settings → Security. Saved passkeys show up in the sign-in page's email autofill, or use the "Use a passkey" link. A passkey also counts as the second step for two-factor, including "Require two-factor for staff", and works on the code screen. Needs an `https://` web address.
- **Require two-factor for staff** — An owner can require 2FA for every owner and admin in the workspace. Anyone without it is taken to setup at their next sign-in. Clients are never required to.
- **Resetting someone's 2FA** — Owners and admins can turn off a locked-out member's 2FA from the team page or a client's contact page. Server operators have `bun run script:disable-2fa`.
- **Security emails** — Users are emailed when their password is reset or changed, when 2FA is turned off, and when a recovery code is used.
- **Custom pipelines and project statuses** — Create, rename, reorder and delete sales pipelines, each with its own stages, from Settings → Workspace. Every workspace starts with a stock Sales pipeline. Project statuses can be added, renamed, recoloured and reordered; the five built-ins can be renamed but not deleted, and clients see your names in the portal.

### Changed

- **Signup creates the account first (hosted).** The plan step is gone from `/signup`. Pricing links like `/signup?plan=pro` or `?plan=lifetime` still go to checkout, right after the account is created.
- **Plan offers inside the app (hosted).** Workspace owners are offered a plan at most three times: after their first client invite or first return visit, as a card after a few days of use, and once when the trial ends. Workspaces already on Free see one plan screen on their next visit. Admins, team members and clients never see them, and self-hosted installs never do.
- **Trial emails say what the workspace did** and link to Pro and Lifetime. A trial email that reaches no owner is now logged as an error.
- **The Lifetime seat count reads the same everywhere:** "Limited to N seats" until 50 have sold, then the live count.

### Security

- **No way around 2FA** — A user with 2FA who signs in by email link (or any way other than their code) can only enter their code or sign out until they do; every other request, Better Auth's own included, is refused.

### Upgrading

New tables (`two_factor`, `passkey`, `plan_offer`, `pursuit_pipeline`, `pursuit_stage`) and columns are created by `prisma db push`, which the Docker image runs on start. Existing workspaces get their stock pipeline and statuses at boot.

## [1.14.0] — 2026-11-09

### Added

- **Potential contracts** — Track work before it's signed. Any project can start as a potential contract, with a stage (Lead, Proposal sent, Waiting on decision), value, expected close, next step and bid details. Mark it Won to turn it into active work, or Lost to archive it; a lost contract can be reopened. A pipeline card on the dashboard shows what's due this week, and new MCP tools list, update, win, lose and reopen potential contracts.
- **Kept internal until won** — Updates, files, tasks, documents, comments and activity made before the win are visible to your team only, and clients can't see open or lost contracts in the portal. After the win, share earlier items one at a time from the project's Internal tab.
- **Cost and margin** — Enter one total cost, or break it down into lines (Labor, Materials, Subcontractor, or your own) or a labor rate times tracked time. Profit and margin update as you go, and value and cost stay editable after the win.
- **Passwordless sign-in for portal clients** — A newly invited client is signed straight in. The login page offers "Email me a sign-in link" whenever the install can send email, and clients who joined by link can set a password later.

### Changed

- **Simpler project page** — Tasks move to the sidebar as a checklist, the update box stays one line until used, updates are a plain feed, and clients, timeline, billing and details share one collapsible card. Settings always shows the Account tab.
- **Dashboard cards can be customized per person.**
- **MCP sign-in rebuilt on `@better-auth/mcp`.** Access tokens are now opaque and stored hashed, and the sign-in endpoints moved to `/api/auth/oauth2/*`. MCP sign-in turns off on its own when the API's public address (`API_URL`, which the Docker image sets from `WEB_URL`) is neither `https://` nor `localhost`; connect with an API key instead. Set `MCP_OAUTH_ENABLED=false` to turn it off yourself.

### Security

- **Better Auth 1.7 closes a critical advisory** (GHSA-965c-763c-88jm), and dependency updates close the other open advisories. One low-severity advisory in `deepmerge` has no fix yet.

### Upgrading

- **AI assistants that connected by signing in must sign in again.** Connections made with API keys keep working.
- **The old MCP sign-in tables are removed before the schema update**, which can't convert them. The Docker image, `bun run dev` and `bun run setup` do this for you. If you apply the schema yourself (`SKIP_DB_PUSH=true`, or `bun run db:push`), first run `bun run packages/database/scripts/drop-legacy-oauth-tables.ts` with `DATABASE_URL` set. See [docs/docker.md](docs/docker.md).

## [1.13.0] — 2026-10-28

### Added

- **Preview as client** — Owners and admins can view any project the way a client sees it, even before a client is assigned. Preview is read-only: the API refuses writes while it's active.

### Changed

- **Client portal project page redesigned** — A milestone progress track, a "Needs your review" banner for deliverables awaiting approval, a project feed paired with a quick-reply composer, and a sticky sidebar with open invoices, recent files and your project lead.
- **Dashboard overview** — KPI cards (active projects, waiting on clients, completed, outstanding), a "Needs your attention" feed for pending reviews and overdue invoices, and a live client activity stream.
- **Agency project page** — Status pipeline, breadcrumbs, sidebar cards for clients, timeline, billing and details, and an inline update composer with an AI weekly summary draft.
- **Settings streamlined** — Logo, color and custom domain now live in one Branding tab with a live portal preview. Settings are General, Branding, Team, Billing & Payments and Integrations; your personal profile moved to the sidebar footer.
- **`STRIPE_CURRENCY` applies to every amount shown** — the dashboard, portal, invoice PDFs and emails, not just the Stripe charge (#90). No rebuild needed.
- **Analytics trackers are read at runtime from `ATRIUM_TRACKERS`.** Tracker tags had been empty in the Docker images since September. Set the variable at runtime and redeploy once. `NEXT_PUBLIC_TRACKERS` still works but is deprecated. The published image ships with no trackers.

### Security

- **Supabase installs: row-level security now covers every table.** It covered 28 of 55, so contacts, documents, comments, notifications and integrations, among others, could be read through the Supabase Data API with the anon key on installs with `SUPABASE=true`. Upgrading applies it; other installs aren't affected.

## [1.12.1] — 2026-10-22

### Security

- **Dependency updates close every critical advisory** (129 known vulnerabilities down to 16, none critical; the rest are build-time tooling). Fixes include Next.js image-optimization remote code execution, Better Auth OAuth refresh-token replay on the MCP login, `proxy-addr` IP spoofing through trusted-proxy checks, a `sanitize-html` XSS bypass, and denial-of-service issues in `path-to-regexp`, `fast-uri`, `brace-expansion`, `multer`, `body-parser` and `qs`. Also updates NestJS, the MCP SDK, Sentry, Prisma and Turbo.

### Fixed

- **Signing in on plain-HTTP installs** (e.g. a LAN IP) returned success and then logged you out. Cookies are no longer forced to Secure when your public URL is `http://`; `SECURE_COOKIES` overrides it. Owners see a dismissible notice on plain-HTTP installs.
- **SMTP test email failed with `WRONG_VERSION_NUMBER`** on the default settings. "Use TLS/SSL" is now a Security mode (STARTTLS, SSL/TLS, None) and the port follows it. Existing settings are converted automatically.
- A `WEB_URL`, `API_URL` or `BETTER_AUTH_URL` without `http://` or `https://` now stops the API at startup with a message naming the variable, instead of crashing with "Invalid URL".

## [1.12.0] — 2026-10-21

### Added

- **Contacts** — A light CRM for owners and admins at `/dashboard/contacts`: contacts and companies, lead sources, notes, linked projects and revenue per contact, follow-up reminders, sortable columns and Linear-style filters, and CSV import/export. Import lets you match each column to a field (several phone columns, referrer, follow-up date, company revenue and size included) and review what will be created before anything is written. Contacts are kept in step with invitations, project clients and invoice payments. Free on all plans. New MCP tools `list_contacts`, `get_contact` and `add_contact_note`.

### Changed

- **People splits into Contacts and Settings → Team** — The sidebar's People page is gone: your staff are managed under Settings → Team (`/dashboard/settings/team`; `/dashboard/team` redirects), and everyone outside your company is in Contacts. Portal clients are contacts with portal access: filter Contacts by "Portal access", and invite, view as client, send a password reset link or remove access from the contact page. A client's portal profile is their contact (company, phone, address, website and a new "About"), every client invitation gets a contact, and search lists clients once. `/dashboard/clients` redirects; the People CSV export and `/clients/:id/profile` are replaced by the Contacts export and contact page.
- **Postgres needs the `pg_trgm` extension** for the new search indexes. The Docker image and `bun run db:push` create it before the schema push; if your database user isn't allowed to, run `CREATE EXTENSION IF NOT EXISTS pg_trgm;` as a superuser or enable it in your managed database's settings before upgrading.
- **Faster across the app** — New database and search indexes, HTTP caching for files and logos, and uploads streamed to storage instead of held in memory.

### Fixed

- **Portal clients could open draft or cancelled invoices by id, and list the workspace's members and invitations.** Both are now refused.
- Workspaces with more than 100 members could lose the roles of members past the first 100.
- Generating an invoice from the same time entries twice at once could bill them twice.
- Switching workspaces could show the previous workspace's cached data.

## [1.11.1] — 2026-10-19

### Added

- **Project progress in the client portal** — Each project in the client's list shows a progress bar ("7 of 12 tasks done") and when it last changed, including task changes, progress updates and new files. Cancelled tasks and client votes don't count toward progress, and projects without tasks show no bar. Idea from @Bizman365's [PexloPortal](https://github.com/Bizman365/PexloPortal) fork, thanks!
- **Cancelled project status** — A new default status for contracts that fall through, so they no longer have to be archived. Existing workspaces get it automatically on the next API start.

### Changed

- Cancelled projects are hidden from the projects list and dashboard count like archived ones. The "Show archived" checkbox is now "Show archived & cancelled", and filtering by the Cancelled status also finds them.
- Cancelled projects no longer appear in weekly client update reminders.
- Dropdowns now have a padded chevron instead of the browser's default arrow, which sat flush against the edge.

## [1.11.0] — 2026-10-17

### Breaking

- **Split deployments must set `INTERNAL_API_URL`.** If you run the web app and API on separate containers or servers, set it on the web app to the API's private address (e.g. `http://atrium-api:3001`) before upgrading. The web app now refuses to start without it, instead of quietly sending every page through your public URL and back. **The Docker image is not affected:** it sets this for you. See [Required for split deployments](docs/configuration.md#required-for-split-deployments).

### Fixed

- **Logged out right after signing in** on Docker installs opened on a different port or a LAN IP (e.g. Unraid). Pages also load faster.
- **Creating or switching organizations failed** on Docker installs (#82, thanks @sidelkins).
- Logos on custom client domains load from that domain.
- Busy instances could hit the rate limit on normal page loads.

### Changed

- The configuration docs now split environment variables into required, required for split deployments, and optional.

## [1.10.0] — 2026-10-15

### Added

- **Slack, Discord and webhook integrations** — Send portal activity to a Slack or Discord channel, or to any URL (Zapier, Make, n8n). Pick from 14 events across projects, tasks, documents, invoices and payments, optionally limited to certain projects. Failed deliveries are retried for about 15 hours, each destination has a delivery log with resend, and one that keeps failing turns itself off and alerts owners and admins. Webhooks are signed (`X-Atrium-Signature`). Private network URLs are refused unless `INTEGRATIONS_ALLOW_PRIVATE_URLS=true`, which also allows plain http for services on your LAN. Pro feature.
- **Deliverable approvals** — Send a design, draft or link for client sign-off from Files. The client approves or requests changes with a note, and you send new versions until it's approved. Clients get a review screen, a "to review" banner and deep links from email; the dashboard shows what's awaiting review. New read-only MCP tool `list_pending_approvals`.
- **14-day Pro trial and Pro features** (hosted) — New workspaces start on a no-card Pro trial that drops to Free automatically. Custom domains, e-signatures, online payments, white-label and integrations are Pro. Self-hosted installs (billing off) keep everything.
- **Weekly client updates and digests** — A drafted weekly update built from the week's work, a Friday reminder to send it and a Monday to-do digest, each sent at the workspace's local time and switchable in Account settings.
- **Invite follow-through** — Invites can be resent, expired ones are marked, and one reminder goes out 3 days after an invite is sent. Client rows show when each client last visited.
- **Portainer template** — One-container install with the built-in database. See [docs/portainer.md](docs/portainer.md).

### Changed

- **API & MCP moved into Settings → Integrations.** The old link redirects.
- Invitation links last 14 days instead of 48 hours, and the email says when they expire.
- Free plan raised to 3 projects, 5 clients and 500 MB.

### Fixed

- **Email logos and OAuth metadata pointed at localhost** on installs that set only `WEB_URL`. `API_URL` now defaults to `WEB_URL`.
- Files that belong to a document no longer appear twice in the Files list.

## [1.9.1] — 2026-10-14

### Fixed

- **Sentry noise from browser extensions and Google Translate** — Errors thrown by injected extension scripts, and React `removeChild`/`insertBefore` failures on pages Google Translate has rewritten, are no longer reported. Real React regressions still are.

### Security

- Upgraded `nodemailer` to 10.0.13 and `@modelcontextprotocol/client` to 2.3.1.

## [1.9.0] — 2026-09-30

### Added

- **MCP server** — Connect Claude, ChatGPT-style agents, or local models to your workspace at `POST /api/mcp` (Streamable HTTP, stateless). Tools cover projects, tasks, clients, notes, updates, and workspace info, scoped to the caller's role. Connect with an API key (Settings → API & MCP) or by signing in with OAuth through a consent page; connected apps are listed and revocable. Keys and grants are pinned to a workspace membership. Set `MCP_OAUTH_ENABLED=false` to turn off sign-in connections. See [docs/mcp.md](docs/mcp.md).

### Security

- OAuth hardening for MCP: PKCE required, redirect URI validation, no CSRF cookie for bearer clients, JSON-RPC batches refused. Row-level security enabled on the new OAuth and API key tables.

## [1.8.7] — 2026-09-26

### Fixed

- **"Invalid origin" on the second sign-in behind a domain or reverse proxy** — The shipped compose file never passed `WEB_URL`, which the bundled Caddy uses as the Origin for API requests. `docker-compose.yml` now passes it through, the entrypoint warns at startup when it is missing, and the docs mark it as required with a new reverse-proxy section. Reported in #70.
- **Built-in database failed to start on a fresh volume** — `psql` was invoked without `-d`.
- **Copy buttons did nothing on plain-HTTP installs** — `navigator.clipboard` only exists in a secure context, so instances served at `http://192.168.x.x` silently failed every copy. All copy buttons (invite links, signature requests, branded login URL, DNS values, task permalinks) now fall back to `execCommand` and show an error toast if that fails too.

### Security

- **Document certificate and view tracking leaked across clients** — `GET /documents/:id/certificate` and `POST /documents/:id/track-view` only checked workspace membership, so a portal client could download another client's signing certificate or add "viewed" events to its audit trail. Both now require access to the document's project.

## [1.8.6] — 2026-09-06

### Fixed

- **`ALLOW_SIGNUPS=false` could be bypassed** — Posting directly to the Better Auth sign-up route still created users. Signup is now enforced in a `user.create` database hook that covers every path that mints a user, so the only way in on a closed instance is a pending, unexpired invitation. The check fails closed. Reported in #68.
- **Analytics undercounting on hosted Atrium** — Statically prerendered auth pages (`/signup`, `/accept-invite`, `/forgot-password`) were built with an empty tracker list. They now render per request and read the tracker at runtime. Identifiers (project ids, org slugs, signing tokens, query strings, page titles) are stripped from every analytics payload. The published image ships with no tracker, so self-hosted installs never report anywhere.

## [1.8.5] — 2026-08-29

### Added

- **Dark mode** — User-controlled toggle (system default) in the dashboard header, mobile nav, and portal header.
- **Per-task breakdown in the Time report** — New "By task" table alongside the project and user views.
- **Log time when marking a task done** — Completing a task from the dashboard prompts to log time against it, skipped if a timer is already running on that task.
- **Simpler portal project status** — The client project page shows a single current-status pill and a Back button instead of the four-pill stepper.

### Fixed

- Time report project dropdown was empty because the page requested more than the API's 100-item cap.
- Time report now honors the `invoiced` filter.
- Task detail modal no longer unmounts when a status change filters the task out of the list.

Several of these were adapted from the Bizman365/PexloPortal fork.

## [1.8.4] — 2026-08-28

### Security

- Upgraded `nodemailer` to 9.x (GHSA-p6gq-j5cr-w38f).

## [1.8.3] — 2026-08-28

### Fixed

- **Sign out pushed below the fold** — The dashboard sidebar stretched to full page height on long pages. It is now pinned to the viewport.

## [1.8.2] — 2026-08-28

### Added

- **Organization switcher** — Users who belong to more than one organization can switch from the dashboard sidebar and mobile drawer, and create an organization from Settings → Organizations. Owners and admins may create one; portal clients may not. Global search and the notification bell moved to a top header bar. Closes #48.

### Changed

- **Accent color setting removed** — It saved to the database but nothing read it. `accentColor` is still accepted and ignored on `PUT /branding` for one release so open tabs don't fail across the upgrade. Closes #43.
- New sessions get a deterministic active organization (most recent owner/admin membership, else most recent membership) instead of an arbitrary pick.

### Fixed

- Notification endpoints no longer 500 on login when the session had no active organization yet.
- Database integration tests split out of the unit suite; unit tests pass with no database running.

## [1.8.1] — 2026-08-13

### Added

- **Disable public signups** — Set `ALLOW_SIGNUPS="false"` to close self-serve signup on a single-company install. Login and invited-client `/accept-invite` keep working. The signup page shows a disabled state, and `GET /health/config` exposes `signupEnabled`. Closes #54.

### Fixed

- **Invoice email linked to a 404** — Notification emails pointed at `/portal/invoices`, which is not a route. Invoice, file, and task notifications now deep-link to the right tab on the portal project page. Reported in #56.

## [1.8.0] — 2026-05-19

### Added

- **Time tracking, built for billable work** — Start and stop timers from the project's Time tab, log manual entries, and turn un-invoiced time into a polished invoice in one click. Invoices default to month-to-date and group by hourly rate. If entries are missing a rate, the current project or member rate is applied automatically.
- **Calendar view** — See tasks, project milestones, and invoices on a month grid or agenda list, with project and type filters. Events respect your local timezone.
- **Invoice preview in-app** — A new View button opens any invoice PDF in a modal directly inside Atrium (dashboard and client portal), so you can check an invoice without leaving the page or downloading it.
- **Reports section** — Dedicated Reports area in the sidebar with a Time report showing totals, per-project and per-user breakdowns, and CSV export. Designed to grow as more reports are added.
- **Streamlined invoice creation** — A single "New Invoice" button now opens a clean menu for creating from scratch, generating from tracked time, or uploading a PDF — replacing the old triple-button row.
- **Reorganized Settings** — Settings is now a tabbed workspace (Account, Workspace, Billing, Payments) so each area has room to breathe and you always know where to find what you need.

### Fixed

- **Merged invoice totals could drift by a cent or two** — When generating an invoice with merged line items, the displayed `Xh @ $Y/hr` math now matches the stored total exactly.
- **Possible duplicate running timers** — Starting a timer from two tabs simultaneously could create two "running" entries. Only one running timer per user is now enforced at the database level.
- **CSV export silently capped at 200 rows** — The time-entries CSV export was truncating large requests without warning; the cap has been raised to 50,000 rows and the export uses a dedicated path that doesn't share the paginated limit.
- **Version footer was hard-coded** — The version number at the bottom-right now reads from the changelog automatically, so it always reflects the deployed release.
- **Rate visibility tightened** — Hourly rate values are no longer included in time-entry list and report responses for members (owner/admin only).
- **Cross-project task assignment guard** — Editing a time entry now rejects task IDs that belong to a different project.
- **Friendlier error states** — Time tab and manual-entry modal now surface load failures with a retry option instead of staying stuck on "Loading…". Settings nav no longer over-highlights sibling routes.

## [1.7.0] — 2026-04-30

### Added

- **View as customer** — See your client portal exactly the way your client sees it. Owners and admins can launch a preview from the Clients list or from any project's client chips, with a clear banner indicating you're in preview mode. Mutations are safely blocked end-to-end (server-side and in the UI), so you can explore freely without changing any real data.

## [1.6.3] — 2026-04-28

### Fixed

- **Saved branding colors were ignored on the dashboard and setup wizard** — the org's primary/accent colors persisted correctly and applied in the client portal, but the `(dashboard)` and `(setup)` route group layouts never set the `--primary`/`--accent` CSS variables, so buttons and accents fell back to the default theme. Both layouts now fetch branding server-side and apply the saved colors via inline CSS variables, matching the portal layout. Reported in #43.

## [1.6.2] — 2026-04-28

### Fixed

- **Client invite signup landed on the org setup wizard** — when an invitee already belonged to another org (e.g. their own agency), the post-invite redirect picked an arbitrary `orgs[0]` as the active org and routed by *that* org's role, sending the client to `/dashboard` (or `/setup` if that org's wizard was incomplete) instead of the inviting org's portal. The invited org id from `acceptInvitation` is now pinned as active before redirecting.

## [1.6.1] — 2026-04-27

### Fixed

- **Password reset emails were never sent** — the forgot-password form posted to `/api/auth/forget-password`, an endpoint Better Auth renamed to `/api/auth/request-password-reset` in v1.4. Requests 404'd silently, so no email was generated. Reported in #40.
- **Auth emails ignored per-org email config** — reset, verification, magic-link, and invitation emails routed through the default sender instead of the System Settings SMTP/Resend config. Each callback now resolves the user's primary org and threads `organizationId` into `MailService.send` so per-org configs are honored.

### Added

- **Admin "Send password reset link" action** — owners and admins can generate a reset URL for any team or client member from `/dashboard/clients`. The link is delivered by email when configured and also surfaced in-app for out-of-band sharing on self-hosted setups where email is unreliable. Owners can reset other owners; admins cannot reset owners; nobody can reset themselves. New `POST /clients/:id/reset-password` endpoint.

## [1.6.0] — 2026-04-26

### Added

- **Link-type file entries** — The Files section now supports adding external links (Nextcloud, Canva, Notion, Google Drive, etc.) alongside hard-uploaded files. A single "+ Add" menu on the project files header replaces the previous upload button with two clearly labeled options (Upload file / Add link). Link entries open in a new tab and do not count against the plan storage quota. Visible read-only in the client portal.
- **oEmbed discovery for project updates** — Project update URLs are now resolved via a server-side oEmbed registry covering Canva, Spotify, SoundCloud, CodePen, and Vimeo. Existing regex providers (YouTube, Loom, Figma, Google Docs) remain a zero-network fast path. Provider HTML is sanitized to an iframe-only allowlist with per-provider host pinning; failed resolutions silently degrade to plain links. Embed cards are capped to `max-w-xl` so they don't dominate the timeline. Twitter/X is intentionally deferred — its oEmbed response is a `<blockquote>` + widgets.js script, which our iframe-only sanitizer rejects.

### Changed

- `POST /files/link` endpoint added (owner/admin only). `download`/`remove` paths branch on file `type` so link entries are never fetched from storage. CSP `frame-src` extended for the new providers' embed hosts.

### Database

- `File.type` (`UPLOAD | LINK`, default `UPLOAD`), `File.url`, `File.description` added. `storageKey`/`mimeType`/`sizeBytes` are now nullable to accommodate link entries; all existing readers filter to `type = UPLOAD` or tolerate nulls.

## [1.4.4] — 2026-04-21

### Added

- **Client task requests** — Clients can submit task requests directly from the project portal via a "New Request" button. Requests appear in the agency's task list with a "Client Request" badge and requester attribution. Clients can cancel their own pending requests; agency members can assign, update status, and resolve them.
- **Task status workflow** — Tasks now have an explicit status (`todo`, `in_progress`, `in_review`, `done`, `cancelled`) instead of a boolean `completed` flag. Dashboard task list supports server-side status filtering. Status changes trigger in-app notifications for the assignee and requester.
- **Task assignee picker** — Agency members can assign tasks to any org member from the dashboard task row. Assignment changes send a notification to the new assignee.
- **Ticket-style task detail modal** — Clicking a task opens a detail modal with description, status, assignee, requester, and an inline label picker. Deep-linking via `?task=<id>` auto-opens the modal and switches to the Tasks tab on both dashboard and portal.
- **Task notifications** — New notification types for client requests, task assignments, and status changes (deduplicated to avoid spamming on rapid edits).

### Changed

- `POST /tasks/mine` endpoint added for client request creation; `PATCH /tasks/:id/cancel` added for client self-cancellation. Existing `POST /tasks` strips `requestedById` from agency-side creates and validates `assigneeId` org membership.
- CSV export of tasks now includes status, assignee, and requester columns.
- Dashboard task list status filter moved to the server; the page now resets to page 1 when the filter changes.

### Fixed

- Task creation modal label picker was clipped by modal overflow — replaced the popover with an inline picker.
- Dashboard task list no longer issues N+1 member lookups when rendering assignees and requesters.
- Playwright `NEXT_PUBLIC_API_URL` was not inlined into the dev web bundle because Next.js only auto-loads envs from its own package directory; the e2e config now pre-loads the monorepo root `.env` before spawning servers.

### Database

- Replaced `task.completed` boolean with `task.status` enum.
- Added `task.requestedById` and `task.assigneeId` with indexes.
- Added composite index on `task(projectId, status)` for filtered list queries.

## [1.4.3] — 2026-04-07

### Added

- **Plan limit upsell prompts** — Free-plan users now see contextual upgrade prompts at the point of friction: a usage counter and upgrade card on the Projects page, member/client limit banners on the People page, and a locked input with inline `PRO` badge on the Custom Domain setting.
- **Billing page redesign** — Plans section is now the primary focus (moved above current plan details). Pro card is visually highlighted with a teal border and "Most Popular" badge. Lifetime card includes a founding member spots meter and a "Become a Founding Member" CTA. Usage meters are compact (2-column, small text).
- **Contextual upgrade banner** — Arriving at the billing page via an upsell prompt now shows a banner explaining why you're there (projects limit, clients limit, or custom domain).
- **Founder Discord access** — Added as a feature bullet on the Lifetime plan.

### Fixed

- Invoice delete button was hidden for `overdue` and `cancelled` invoices — now any non-`paid` invoice without a Stripe payment intent can be deleted.
- Upsell components were reading `sub.plan` directly but the billing API wraps it as `sub.subscription.plan`, causing plan limits to never apply.
- Billing tab not opening when navigating to `/dashboard/settings/account?tab=billing` — `billingEnabled` wasn't in the sync effect's dependency array, so the tab stayed on Profile until a second interaction.
- Upgrade links redirected through `/dashboard/settings/billing` (which itself redirected) — all links now point directly to `?tab=billing`.

## [1.4.2] — 2026-04-05

### Added

- **Optional telemetry** — Self-hosters are prompted on first login to opt in to anonymous crash reporting via Sentry. Owners can change their preference at any time in Settings → General → Error Reporting. No personal data, client data, or identifiable information is ever included. See [docs/telemetry.md](docs/telemetry.md) for a full breakdown of what is and isn't collected.

### Security

- **Sentry `beforeSend` scrubber** — All Sentry configs (browser, Next.js server, edge, API) strip cookies, `Authorization` headers, and any user identity fields before events are transmitted, making the "no PII" guarantee enforceable at the code level.

## [1.4.1] — 2026-04-05

### Added

- **Custom domains** — Point your own domain (e.g. `portal.yourcompany.com`) to the client portal. Caddy provisions SSL automatically on first visit. Includes DNS setup instructions for Cloudflare, Route 53, GoDaddy, Namecheap, and more. On hosted plans this is a paid feature; self-hosters get it for free.
- **Branded login page** — The `/login` page now automatically shows your logo and brand colors on single-org (self-hosted) instances. No configuration needed — upload a logo in Settings and it appears. Hosted users can find their `/login/[slug]` URL with a copy button in Branding settings.
- **Dynamic payment methods** — The Payments settings section now fetches your Stripe account's active capabilities and shows only the payment methods available to you (Card, ACH, SEPA, iDEAL, Klarna, Affirm, Afterpay, and more). Inactive BNPL methods link directly to the Stripe dashboard to enable them. Selected methods are persisted and used when generating Stripe Checkout sessions.

### Changed

- **Settings page redesigned** — System Settings reorganised into three tabs (Branding, General, Payments) instead of a single long scroll. Save buttons are scoped to each section.
- **Runtime billing config** — `BILLING_ENABLED` is now read at runtime via `GET /api/health/config` instead of being baked into the Next.js build. Changing billing state no longer requires a rebuild.
- **Env var cleanup** — `BETTER_AUTH_URL` consolidated into `API_URL`. `NEXT_PUBLIC_DOMAIN` and `MAIN_DOMAIN` removed — the app now derives the hostname from `WEB_URL`. Existing deployments using `BETTER_AUTH_URL` continue to work via a backwards-compatible fallback.
- Better Auth sessions now persist for 30 days instead of expiring at the end of the browser session.

### Fixed

- Settings page crashing with `Cannot read properties of undefined (reading 'slug')` when billing subscription response was missing the `plan` field.
- Billing plan selection not loading plans on the signup page when `billingEnabled` resolved asynchronously.

### Upgrade Notes

If you set `BETTER_AUTH_URL` in your `.env`, rename it to `API_URL`. The old name still works as a fallback but will be removed in a future release.

## [1.4.0] — 2026-04-04

### Added

- **Client invoice payments via Stripe** — Clients can now pay invoices directly from the portal with a "Pay Now" button. Supports Direct Keys (paste your Stripe secret key) or Stripe Connect OAuth for a white-labeled experience. Invoices are automatically marked as paid when the Stripe webhook fires.
- **Global search** — Full-text search across projects, files, clients, and updates. Open with `Cmd+K` from anywhere in the dashboard.

### Changed

- **Invoice draft/send UX** — Invoice creation modal now has separate "Save as Draft" and "Send to Client" buttons, replacing the previous two-step flow. Draft invoices are hidden from the client portal.
- Docker deployment guide updated with Stripe Connect environment variables (`STRIPE_CONNECT_CLIENT_ID`, `STRIPE_CONNECT_WEBHOOK_SECRET`, `STRIPE_CURRENCY`).
- New `docs/stripe.md` covering both Direct Keys and Connect modes with step-by-step setup instructions.

### Fixed

- Duplicate search dialog appearing when both GlobalSearch instances received `Cmd+K` simultaneously.
- Hardcoded `X-Forwarded-Proto: https` in Caddyfile that caused issues behind certain reverse proxies.
- `DIRECT_URL` fallback in Docker entrypoint to prevent Prisma validation errors on startup.

## [1.3.4] — 2026-04-01

### Added

- **Global search** — Press `⌘K` (or `Ctrl+K`) anywhere in the dashboard to open a command palette that searches across projects, tasks, files, and people in real time. Results are grouped by type with keyboard navigation (arrow keys + Enter). A search icon in the top-right sidebar header provides a mouse-accessible trigger.
- **Content embedding** — Paste a YouTube, Loom, Figma, or Google Docs/Sheets/Slides link into any project update and an inline preview will automatically appear below the text. Up to 3 embeds per update. A fallback "Open in …" link is shown for providers that require login.

## [1.3.3] — 2026-03-21

### Added

- **Comments** — Reply to project updates and tasks from the dashboard or portal.
- **Client updates** — Clients can now post updates from the portal.
- **Tags & Labels** — Create org-wide labels in System Settings and assign them to projects, tasks, files, and clients. Filter projects by label on the projects list page. Colored badges display throughout the dashboard.
- **In-app notifications** — Real-time notification bell in the dashboard and portal with unread count, mark-as-read, and mark-all-read.
- **Push notifications** — Browser push notifications for project updates, task assignments, and comments via Web Push (VAPID). Service worker included.
- **CSV data export** — Download projects, invoices, people, and tasks as CSV files from their respective pages.

### Security

- **kysely** override `0.28.11` → `0.28.14` — fixes two SQL injection vulnerabilities (CVE-2026-32763, CVE-2026-33468)
- **fast-xml-parser** override `5.4.1` → `5.5.7+` — fixes XML entity expansion (CVE-2026-33036) and input validation (CVE-2026-33349)

### Upgrade Notes

New database tables: `comment`, `label`, `project_label`, `task_label`, `file_label`, `member_label`, `notification`, `push_subscription`. New relation columns on `project`, `task`, `file`, and `member`. Docker handles this automatically via `prisma db push` in the entrypoint; bare-metal deployments must run `bun run db:push` after updating.

## [1.3.2] — 2026-03-21

### Added

#### Mobile-Responsive UI
- **Collapsible sidebar** — Slide-out hamburger menu on mobile with backdrop, auto-close on navigation
- **Adaptive project detail** — Collapsible `<details>` card for project metadata on mobile so tabs are immediately accessible
- **Responsive layouts** — Padding, tab bars, and flex layouts adapt across all dashboard and portal views
- **Responsive button labels** — "Upload Invoice" shortens to "Upload" on small screens

#### Testing
- Mobile navigation e2e tests (hamburger visibility, drawer open/close, route-change auto-close, desktop sidebar)

### Fixed
- Email errors in password reset and verification now propagate to the user instead of being silently swallowed
- Removed PII (email addresses) from error logs in onboarding controller
- Signup error logging now captures only `message` and `code` instead of full error object

### Security
- Next.js updated to 15.5.14 (patches CVE HTTP request smuggling + disk cache exhaustion)

## [1.3.1] — 2026-03-18

### Breaking Changes

- **Documents start as drafts** — Uploaded documents are no longer immediately visible to clients. Admins must click "Send to Client" (or use "Upload & Send") to make them visible. Existing pending documents are unaffected.
- **New version resets responses** — When an admin uploads a new version of a sent/signed document, all client responses and signatures are cleared and the document returns to "pending" for re-review. This enables scope change tracking but means clients must re-sign.
- **Unified upload flow** — The separate "Upload File" button is removed. All uploads go through the document modal (title, type, optional signature/approval). For quick file shares, use type "Other" and hit "Upload & Send".

### Added

#### Document Lifecycle
- **Draft status** — Documents start as drafts, invisible to clients until explicitly sent
- **Send workflow** — `Send to Client` transitions draft → pending and notifies clients via email
- **Void documents** — Cancel sent documents with optional reason; clients see read-only "Voided" badge
- **Audit trail** — Every document action (created, sent, viewed, signed, voided, expired) logged with timestamp, user, IP, and user agent. Viewable from the dashboard

#### E-Signature Enhancements
- **Field types** — Signature, date (auto-fill), initials, text input, and select (radio options) fields
- **Signing order** — Sequential signing enforcement; locked fields show "Waiting..." until prior signers complete
- **Signer assignment** — Assign specific fields to specific project clients
- **Admin signing** — Admins/owners can sign documents directly from the dashboard
- **Type-to-sign default** — Signature pad now defaults to type mode (draw still available)

#### Expiration & Reminders
- **Document expiration** — Set expiry (7/14/30/60/90 days) when sending; auto-expired by hourly cron
- **Automatic reminders** — Email reminders to unresponsive clients at configurable intervals (1-7 days)

#### Direct Signing Links
- **Access tokens** — Generate secure signing links for clients (SHA-256 hashed, time-limited)
- **Public signing page** — `/portal/sign/[token]` renders signing UI without portal login
- **Token revocation** — Admins can revoke individual signing links
- **Token cleanup** — Daily cron deletes expired tokens older than 30 days

#### Completion Certificate
- **PDF certificate** — Auto-generated completion certificate with document info, signer table, and full audit trail
- **Download** from both dashboard and portal when document is fully signed

#### Client Choices
- **Question with options** — Attach a question with radio button choices to any document; client must select one

#### UI Improvements
- **Unified Files tab** — Documents and files merged into single "Files" tab with one Upload button
- **Simplified upload modal** — Progressive disclosure: title + type + file upfront, signature checkbox for PDFs, advanced options collapsed
- **Upload & Send** — Primary CTA sends immediately; Save Draft for preparation
- **Auto-populate title** from filename on file selection
- **Three-tier action bar** — Primary action (solid button), secondary actions (icon group), destructive actions (right-aligned, danger on hover)
- **Continuous PDF scroll** — All pages render in a scrollable view with lazy loading via IntersectionObserver
- **Voided/expired states** in portal — Read-only badges, no action buttons

#### Document Versioning
- **Version history** — Upload new file versions to any document (draft or sent). Previous versions preserved with uploader name and timestamp
- **Restore versions** — Restore any previous version with one click; creates a new version entry for traceability
- **Scope change tracking** — Uploading a new version on a sent document resets to "pending" so clients re-review the changes
- **Version badge** — Documents with multiple versions show a "v2", "v3" etc. badge

#### Direct Signing Links
- **Generate signing links** — Create secure, time-limited signing URLs for specific clients from the dashboard
- **Manage links** — View active links, copy URLs, and revoke links per document
- **Token security** — SHA-256 hashed tokens, rate-limited public endpoints, auto-cleanup of expired tokens

#### Email Templates
- `DocumentReminderEmail` — Reminder for unresponsive clients with optional expiry date
- `DocumentSigningTurnEmail` — "Your turn to sign" notification for sequential signing

#### Testing
- 82 unit tests for `DocumentsService` covering all business logic paths
- 13 new E2E API tests (send, void, audit trail, field locking, token generation, expiry validation)

### Fixed
- Certificate page overflow — audit trail now properly spans multiple pages
- Token endpoint response filtered — no internal IDs exposed to unauthenticated users
- Signature fields locked on sent documents — prevents editing after clients have signed
- `requiresSignature` enforced as PDF-only on the API
- Send blocked for signature documents with zero fields placed
- `expiresInDays` validated on send endpoint (1-365 range)
- Signing audit events logged synchronously for compliance
- Notification type safety — removed unsafe `as any` cast
- `fetchSigningInfo` stale closure fixed in signing viewer

### Upgrade Notes

Schema changes require `bun run db:push`. **Data migration needed**: run `bun run packages/database/scripts/migrate-document-sent-at.ts` to backfill `sentAt` on existing pending documents. New tables: `document_audit_event`, `document_access_token`. New columns on `document` and `signature_field` models.

## [1.3.0] — 2026-03-17

### Added

- **Documents** — Upload quotes, contracts, and NDAs to projects. Clients review inline and accept/decline with optional reason. Admin sees status, decline reason, and can reset to re-request.
- **Decision tasks** — New task type where clients vote on options. Vote counts hidden until all clients have voted.
- **Activity feed** — Document responses and decision votes appear in the project updates timeline.
- **Email notifications** — Clients notified on document uploads, invoice uploads, and decision results. Admins notified on client responses.
- **Invoice uploads** — Upload PDF/image invoices as an alternative to itemized invoices.
- **Payment settings** — Configure payment instructions and method (bank transfer, PayPal, Stripe, other) with encrypted storage.
- **Portal UX** — Pending actions banner, badge counts on Files tab, confirmation dialog on accept/decline, inline document viewer modal.
- **Responsive layout** — Dashboard and portal stack vertically on small screens; tabs scroll, forms wrap.
- Configurable rate limiting via `THROTTLE_LIMIT` and `SIGNUP_THROTTLE_LIMIT` env vars.

### Fixed

- Portal invoice pagination now filters server-side by project (was client-side, broke page counts)
- Activity logging errors now logged instead of silently swallowed
- Tracker script injection hardened: `NEXT_PUBLIC_TRACKERS` validated against attribute whitelist
- React hydration mismatch (#418) suppressed on root elements

### Upgrade Notes

Additive schema changes only (new tables + nullable columns). No data migration needed. Docker entrypoint handles it automatically; manual deployments run `bun run db:push`.

## [1.2.1] — 2026-03-12

### Added
- Default Atrium logo on landing page and sidebar (falls back when no custom branding is set)
- "Hide logo" toggle in branding settings for orgs without a company logo
- Sidebar and portal header automatically reflect branding changes after save (no refresh needed)

### Fixed
- README image paths not rendering on GitHub (`public/` → `./public/`)

## [1.2.0] — 2026-03-11

### Added

#### Account Deletion
- Owners can delete their account and cascade-delete their organization (projects, files, invoices, clients)
- Password re-authentication required before deletion
- Type-to-confirm dialog requiring `DELETE <org name>`
- `GET /api/account/deletion-info` preflight endpoint returns org ownership context
- Clients (non-owners) can delete their own account from portal settings
- E2E tests for deletion flow, credential invalidation, and non-owner visibility

#### Supabase Row Level Security
- `enable-rls.sql` enables RLS on all 21 tables and revokes `anon`/`authenticated` access
- `bun run db:rls` command to apply manually
- Docker entrypoints apply RLS automatically when `SUPABASE=true`
- Safe for plain Postgres — gated behind env var, skipped by default

#### Docker
- Built-in PostgreSQL 16 bundled in the unified Docker image — no separate database container needed
- `USE_BUILT_IN_DB` toggle: set to `false` with a `DATABASE_URL` to use an external database
- Graceful shutdown of built-in PostgreSQL on container stop
- Docker Hub overview with quick start, Compose examples, and env var reference
- `scripts/update-dockerhub-readme.sh` to push Docker Hub description from `docker/DOCKERHUB.md`
- Docker deployment documentation (`docs/docker.md`)

#### Unraid
- Unraid Community Applications template with single-container setup
- Template repo at `Vibra-Labs/unraid-templates` linked as git submodule
- PR submitted to `selfhosters/unRAID-CA-templates` for CA listing

#### Invitations
- Accept-invite auto-login when a user signs up with an already-existing account
- Accept-invite sets active organization before redirect

#### UX
- Portal `/portal` redirects to `/portal/projects`
- Danger zone section visible to all dashboard users (owners and non-owners)

### Security
- Comprehensive security audit with findings documented in `SECURITY_AUDIT.md`
- DTO validation added for project and task inputs (`@IsDateString`, `@MaxLength`)
- Path traversal protection in local file storage (reject `..` in keys)
- Branding logo upload restricted to image MIME types
- Update attachment size validated against system settings before storage
- Caddyfile hardened with `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` headers
- PostgreSQL port no longer exposed to host in production `docker-compose.yml`
- Generic password verification error message to prevent user enumeration
- `DELETED_USER_SENTINEL` constant in shared package for anonymized user references

### Changed
- Deploy workflow now only pushes to Docker Hub (removed Google Cloud Run and Firebase Hosting steps)
- Shared `setActiveOrgAndRedirect` helper replaces duplicated org-switch-and-redirect logic
- Organization deletion now purges file blobs from storage provider (not just DB records)

### Fixed
- Dockerfile missing `ca-certificates` package broke PostgreSQL apt repo setup

## [1.1.0] — 2026-03-09

### Added

#### Billing & Subscriptions
- Stripe integration with test/live mode toggle via `STRIPE_MODE`
- Subscription plans (Free, Pro, Lifetime) with DB-seeded configuration
- Checkout flow via Stripe Checkout Sessions
- Stripe Customer Portal for managing payment methods
- Webhook handler for checkout, subscription updates, invoice events
- Usage meters (projects, storage, team members, clients) on billing page
- Plan limit enforcement via `PlanGuard` and `@PlanLimit()` decorator
- Lifetime plan with seat cap tracking
- Lazy free plan initialization for orgs created before billing was enabled

#### Performance
- In-memory session cache (30s TTL) — reduces DB round trips from 8+ to 2 per page load
- Auth routes bypass and invalidate cache to prevent stale org context

### Fixed

- Auth controller uses `BETTER_AUTH_URL` for request origin instead of `WEB_URL`
- Session cache invalidation on auth mutations prevents 401 "Organization context required" errors
- Invoice update/delete mutations now scope Prisma queries to `organizationId` (prevents potential cross-org TOCTOU race)
- Browser autofill no longer overrides dark mode input backgrounds
- Sign-in button shows spinner during login

### Security

- Removed scripts containing hardcoded credentials
- Sanitized infrastructure docs (removed project IDs and service refs)
- GitHub Actions deploy workflow uses variables instead of hardcoded URLs
- Added `.firebase/`, `.firebaserc`, `firebase.json`, `*.pem`, `*.key` to `.gitignore`

### Database

- New models: `SubscriptionPlan`, `Subscription`
- Subscription linked to Organization (1:1) with Stripe customer/subscription IDs
- Plan features stored as string array, limits as integers (-1 = unlimited)

## [1.0.2] — 2026-03-02

### Security
- Fix IDOR in invoice creation and project client assignment
- Remove SVG uploads, sanitize Content-Disposition headers
- Add access control to update attachment and file list endpoints

### Fixed
- Invoice status transition validation, PDF page breaks, dueDate clearing
- Linkify regex `/g` flag bug, SMTP cache scoping and TTL eviction
- Notification emails now receive organizationId for SMTP routing

### Changed
- Deduplicate `assertProjectAccess`, `contentDisposition`, and `linkify` into shared helpers
- Replace all `any` types with proper type definitions

## [1.0.1] — 1.0.1

### Added

#### Tasks
- Create, reorder, and track tasks per project
- Inline task creation with due date picker in dashboard
- Clients see read-only task lists in the portal
- Client notification emails on task creation

#### Invoicing
- Full invoice lifecycle with auto-numbered invoices (INV-0001)
- Line items with quantity, unit price, and calculated totals
- Status workflow: draft → sent → paid / overdue
- Invoice stats dashboard (total, outstanding, paid amounts)
- Client-facing invoice list and detail views in portal
- Client notification emails when invoices are sent

#### Internal Notes
- Team-only notes on projects (create, list, delete)
- Collapsible "Internal Notes (Team Only)" section in project detail
- Fully isolated from client portal

#### Client Profiles
- Self-service profile editing (company, phone, address, website, description)
- Admin profile viewing in client list
- Profile form in portal settings

#### Email Verification
- Verification email sent on signup via Better Auth
- `/verify-email` page with verified/unverified states
- Non-blocking dashboard banner with "Resend verification email" button
- Email verification is optional — self-hosted users without email can still log in

#### Notifications
- Email notifications for project updates (sent to all assigned clients)
- Email notifications for new tasks
- Email notifications when invoices are marked as sent
- Fire-and-forget delivery — notification failures never block API responses
- Parallel email delivery via `Promise.allSettled`

#### System Settings
- `SystemSettings` Prisma model with per-organization config
- Admin settings UI at `/dashboard/settings/system`
- Email provider configuration (Resend or SMTP) from the UI
- Sensitive fields encrypted at rest (AES-256-GCM with HKDF-derived key)
- Dynamic file upload size limits (configurable per org, 1-500 MB)
- "Send Test Email" button to verify email config
- DB settings with env-var fallbacks: `DB setting → env var → default`

#### Setup Wizard
- 5-step first-run wizard at `/setup` for new organizations:
  1. Organization profile (name, logo, colors)
  2. Email configuration (None / Resend / SMTP with test send)
  3. Create first project
  4. Invite first client
  5. Completion summary
- Automatic redirect from dashboard for owners who haven't completed setup
- Steps 2-4 are skippable

#### Security
- CSRF protection via double-submit cookie pattern
- Auth secret validation — refuses to start in production with default secret
- File download authorization — members must be assigned to the project
- CSRF guard skips unauthenticated requests (no session = no CSRF risk)
- CSRF token auto-retry on first mutating request from the frontend

### Fixed

- Invitation email grammar: "You have been invited you" → "You have been invited"
- Welcome email template wired up (was dead code)
- Invoice number race condition — serializable transaction with P2002 retry
- `@IsEmail()` validator no longer rejects `null` when clearing email settings
- File size validation returns HTTP 413 (`PayloadTooLargeException`) instead of 400
- Invoice stats computed via DB aggregation instead of loading all records into memory
- Welcome email failures now logged instead of silently swallowed
- SMTP transporter cached and reused instead of created per email
- Multer hard limit lowered from 500 MB to 200 MB
- `sanitizeFilename` deduplicated into shared utility
- Update attachments now appear in Files tab immediately (file list refreshes after posting/deleting updates)

### Changed

- Signup redirects to `/setup` wizard instead of directly to `/dashboard`
- Invoice numbers use 4-digit padding (INV-0001 instead of INV-001)
- Encryption key derived via HKDF instead of using auth secret directly
- Frontend settings page uses boolean flags instead of fragile mask string comparison

### Database

- New models: `Task`, `Invoice`, `InvoiceLineItem`, `ProjectNote`, `ClientProfile`, `SystemSettings`
- New relations on `Project`: `tasks`, `invoices`, `notes`
- Added `setupCompleted` field to `Organization` model
- Added indexes on `Member` table (`organizationId`, `userId`)

### Tests

- 165 unit tests across 16 test files (0 failures)
- New test suites: settings service, settings DTO, invoices service, notifications service, mail service, setup controller, sanitize utility
- Updated: CSRF guard (19 tests), files service (13 tests)
- E2E tests for all new features: tasks, invoicing, notes, client profiles, email verification, notifications, system settings, setup wizard, portal isolation
