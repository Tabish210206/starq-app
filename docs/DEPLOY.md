# Deploy the STARQ API

[`render.yaml`](../render.yaml) provisions one paid, always-on Node web service rooted at `backend/`, same-region managed PostgreSQL with public DB access disabled, and a persistent private-upload disk. The sample region is Singapore; confirm region and data residency before provisioning. Keep one instance, no sleep or autoscaling. Render terminates HTTPS; set `API_BASE_URL=https://<owner-api-host>/api/v1` in the release client configuration. Do not bundle backend secrets in the app.

## Build, migrate, start

Run from `backend/` on Node 22 (the Blueprint pins the runtime). Supply the environment to all commands using the host's secret manager.

```sh
npm ci --include=dev
npx prisma generate
npm run build
npm run migrate
npm start
```

`npm run migrate` is the pre-deploy step on Render. Run it against the intended database, not a preview/staging URL, before starting the new release. Back up before schema changes. If Prisma reports drift or an incomplete migration, stop and investigate; never use `prisma db push` to repair the live DB. Seed only owner-approved launch catalog, prices, cities and coverage; `npm run prisma:seed` supplies example catalog data for local/staging use.

The readiness URL is `/api/v1/health`: HTTP 200 means the process can query PostgreSQL; HTTP 503 means the DB check failed. The process also requires DB connectivity at boot. Production does not serve `/api/docs`. A persistent disk means a brief outage during update; schedule deployments accordingly.

## Production environment

| Variable | Value / contract |
|---|---|
| `NODE_VERSION`, `NODE_ENV` | Node 22 and `production`. `NODE_VERSION` is a Render setting, not read by the app. |
| `DATABASE_URL` | Managed private PostgreSQL URL, injected by the Blueprint. Use TLS where required by the provider. |
| `PORT` | Injected by the host (Render defaults to `10000`); without it the API uses `3000`. |
| `JWT_SECRET` | At least 32 bytes of random secret material encoded as hex or base64. Use the Blueprint-generated value (256 bits) or `openssl rand -hex 32`; no checked-in/default production secret. Rotating it invalidates sessions and unconsumed codes. |
| `OTP_REQUIRED` | `true`; also the default. |
| `ALLOW_INSECURE_SOCIAL_LOGIN`, `ALLOW_MOCK_PAYMENTS` | Both `false`. Do not enable these on a public host. |
| `FAST2SMS_API_KEY` | Set for Fast2SMS OTP; this takes precedence when nonempty. The Blueprint prompts for this by default. |
| `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID` | To use MSG91 instead, remove the Fast2SMS prompt/key and set both values in the host (use the approved OTP template ID). Required with no Fast2SMS key outside the isolated review environment. |
| `OTP_TRUST_PROXY_HOPS` | Required in production (outside review mode); the Blueprint prompts for it and the API refuses to boot without it. `0`: use the socket address. `1`: trust the nearest proxy to append the real client IP to `X-Forwarded-For`. Set `1` only after the ingress check under **Owner actions** confirms exactly one appending trusted hop and no alternate direct route to the API. If every request reaches the API from a shared edge address, the twenty-per-IP hourly cap applies to all clients together. |
| `SECURE_DOCS_DIR` | Absolute directory on the mounted disk: `/var/data/starq-private` in this Blueprint. Never serve it as static content. |
| `CORS_ORIGIN` | Optional comma-separated HTTPS origins for browser clients. Leave unset for the native app alone. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Set all three to enable paid production checkout. Use owner-managed live merchant keys and a separate webhook signing secret generated with `openssl rand -hex 32`. Startup checks the encoding and rejects placeholders and structurally predictable keys (repeated blocks, counting runs); it cannot prove randomness, so generating every secret securely remains an owner action. Leave all three empty to start public production with payments unavailable. Use test credentials only in non-production staging. Deliver `payment.captured`, `payment.failed` and `order.paid` to `/api/v1/payments/webhook`. |
| `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` | Optional Firebase service account configuration. Without them, no push is sent; the app also needs its own values ([Notifications](PUSH_NOTIFICATIONS.md)). Deploy the backend before an app that uses its new endpoints. Literal `\n` in the private key is supported. |
| `PARTNER_SCHEDULING_BUFFER_MINUTES`, `REVIEW_REWARD_POINTS` | Optional business overrides. Defaults: 30 minutes, 10 points. |
| `DISABLE_PHOTO_RETENTION_CLEANUP` | Leave unset/false to run photo cleanup. |
| `PLAY_REVIEW_MODE` | Leave unset/false for production. See isolated review below. |

OTP codes last five minutes, are single-use and stop after three incorrect attempts. SMS requests are limited to one per phone per 30 seconds, five per phone per rolling hour and twenty per client IP per rolling hour, even when delivery fails. Expired challenge and send-history rows older than 24 hours are pruned during later traffic. Monitor OTP dispatch failures and rate-limit responses separately from readiness; never log OTPs in production.

Set `GOOGLE_GEOCODING_API_KEY` on the API service to enable address search and reverse geocoding. Use a server key restricted to the Geocoding API and the server's outbound addresses. The Android Maps key belongs in the app build.

## Bootstrap a staff operator

From a trusted one-off shell on the migrated deployment, supply `ADMIN_PASSWORD` (unique random password, 16+ characters and at most 72 UTF-8 bytes) from the owner vault. The CLI takes an email, optional display name and optional Indian mobile number; omit the phone if the operator should only use password login.

```sh
npm run create-admin -- "$OPERATOR_EMAIL" 'STARQ Operator'
unset ADMIN_PASSWORD
```

Use a dedicated email and, if supplied, a dedicated phone. The command fails if either is already in use and leaves the existing identity untouched. Sign in using email and confirm `/api/v1/admin/stats` succeeds. Don't use reviewer credentials for real operations.

## Play reviewer access

Admin authorization sees the entire database. **Never seed Play reviewers into the customer database or give a reviewer a production operator account.** Prepare an isolated HTTPS review environment with its own empty migrated database, JWT secret and private disk; never restore real data into it. Set `NODE_ENV=production`, `PLAY_REVIEW_MODE=true`, and keep impersonation and mock payments disabled. In review mode OTP issuance and public registration are off; regular password login verifies individual account passwords. Leave SMS/Firebase credentials unset. Leave the Razorpay key ID, key secret, and webhook secret unset. Review uses the seeded history and disables checkout. The three fixture accounts are protected from self-deletion in this environment.

Supply three distinct random passwords (16+ characters and at most 72 UTF-8 bytes) to the one-off shell as `PLAY_REVIEW_CUSTOMER_PASSWORD`, `PLAY_REVIEW_PARTNER_PASSWORD`, `PLAY_REVIEW_ADMIN_PASSWORD`. From `backend/`:

```sh
npm run migrate
npm run seed:play-review
unset PLAY_REVIEW_CUSTOMER_PASSWORD PLAY_REVIEW_PARTNER_PASSWORD PLAY_REVIEW_ADMIN_PASSWORD
```

The seed refuses databases containing other accounts and reuses the same account and fixture IDs on repeat runs. It creates no phone numbers, identity documents, payment records or real dispatches. On the public API, set `PLAY_REVIEW_ORIGIN` to the isolated service's HTTPS origin (without `/api/v1`) and `PLAY_REVIEW_JWT_SECRET` to the isolated service's `JWT_SECRET` via the secret manager. Use a different secret for the public API's own `JWT_SECRET`. Leave both routing variables unset on the isolated service. The public build keeps its normal API URL. Only a designated fixture email at password sign-in or a signed review session can use the review route. The review service verifies the password and authorizes the requested role. Review access is restricted to fixture reads and the partner fixture's mode switch.

Test the exact release artifact from an external network:

- `customer@review.starq.test`: choose email/password on Sign In; open **Bookings** to see the sample completed wash.
- `partner@review.starq.test`: sign in the same way. If the app opens in Customer Mode, open **Profile → Switch to Partner Mode**. Open job history to inspect the sample assigned partner booking. Repeat after switching to Customer Mode and signing out to verify the next reviewer can recover the walkthrough.
- `admin@review.starq.test`: sign in the same way; open **Overview** or **Bookings**. The completed example is synthetic and paid nothing.

Before public submission, verify ordinary signup and OTP still use the public service, all three reviewer logins reach their isolated fixtures, and review tokens are rejected by production authentication. Confirm review sessions cannot start checkout, mutate admin records, or delete fixture identities. Share the verified steps and credentials privately in Play Console **App access** and keep access location-independent while review is active. Rotate the passwords and keys when review ends.

## Local verification

To exercise admin provisioning and OTP controls without real SMS, set `STARQ_TEST_DATABASE_URL` to a disposable local PostgreSQL database. From `backend/`, run `DATABASE_URL="$STARQ_TEST_DATABASE_URL" npm run migrate`, then `npm test -- --runInBand auth config partners`. The integration specs write temporary accounts and OTP challenges; do not point them at a shared or production database.

## Backups and recovery

- Confirm the database plan provides [point-in-time recovery and exports](https://render.com/docs/postgresql-backups), set a retention policy, and take an encrypted pre-deploy export before schema changes. Limit backup access to owner-designated operators.
- Use Render [encrypted disk snapshots](https://render.com/docs/disks#disk-snapshots) and separate encrypted private-file exports for the required retention period. Coordinate files and DB recovery points: DB records refer to filenames on the disk. Keep uploads, exports and download links private.
- Rehearse restoring DB and files to an isolated service. Confirm readiness, a staff login and an authorized private file download; verify a non-authorized account is denied. Alert on failed health, disk capacity, OTP send failures and Razorpay webhook/capture errors. Test real OTP and non-production checkout separately from the readiness probe.

## Owner actions

- Approve region, processor/data residency, billing and retention; provision paid Render service, private Postgres, persistent disk, backups, DNS and HTTPS. Set the app build's exact public API origin.
- Verify the ingress topology before public OTP; this needs owner access to the host and database and is not covered by repository tests. Confirm with the host that exactly one proxy appends the client address to `X-Forwarded-For` and the service has no other public route, then deploy with `OTP_TRUST_PROXY_HOPS=1`. From two different networks (e.g. Wi-Fi and mobile data) request an OTP for two owner phones, then repeat from one of them with a forged `X-Forwarded-For: 203.0.113.9` header. In the DB, `SELECT phone, "ipHash", "createdAt" FROM "OtpCode" ORDER BY "createdAt" DESC LIMIT 3;` must show distinct `ipHash` values for the two networks and the same `ipHash` for the forged and unforged requests from one network. If either check fails, do not launch OTP until the topology or setting is corrected.
- Activate Fast2SMS or MSG91 with an India-capable approved sender/template (including any DLT approval); inject secrets privately and verify real OTP registration and login on target phones after deployment.
- Approve catalog, prices and service coverage; bootstrap and verify staff admin/partner. Complete Razorpay KYC/auto-capture, add live keys and signed webhook, and validate the charge/refund workflow before paid rollout. Provide Firebase credentials only if delivery is in scope and tested.
- Provision the isolated review service, configure the public API review route, and test all three reviewer accounts through the release artifact before entering the verified steps and credentials privately in Play Console. Never give Google access to real customer data.
