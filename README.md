# STARQ – Doorstep Car & Bike Wash

Flutter app (customer, service partner and admin in one app) + NestJS/Prisma backend with Razorpay payments, OTP login and live GPS tracking.

## Features
- **Customer:** mobile OTP sign-up/login, book a wash (car/bike), Razorpay payment, live partner tracking, booking history, rewards, Help & Support (complaints, FAQs, policies).
- **Service partner:** online/offline, assigned jobs, step-by-step job flow (on the way → arrived → washing → completed), decline job, call/navigate to customer, earnings, live GPS sharing.
- **Admin:** overview stats, booking requests, assign/reassign partner, cancel bookings, complaints with replies, add/deactivate partners.

## Structure
| Folder | What |
|---|---|
| `lib/` | Flutter app |
| `backend/` | NestJS API (Prisma + PostgreSQL) |
| `docs/` | Architecture, payments, legal policies |

## Run locally
1. `backend/.env` – copy `backend/.env.example` and fill values (DB, JWT, Razorpay, OTP).
2. `.env` (project root) – copy `.env.example`. Required in every build mode; the app stops at startup if it is missing.
3. Windows: double-click **`RUN_STARQ.bat`** (starts backend + installs app on a USB-connected Android phone).

Manual:
```bash
cd backend && npm ci && npx prisma generate && npm run migrate && npm run start:dev
# new terminal, phone connected
adb reverse tcp:3000 tcp:3000
flutter pub get && flutter run
```
Create a local admin: set `ADMIN_PASSWORD` (16+ characters, max 72 UTF-8 bytes) in your shell, then run `npm run create-admin -- admin@example.com "Admin"` from `backend/`.

For real OTP, set `FAST2SMS_API_KEY` or both `MSG91_AUTH_KEY` and `MSG91_TEMPLATE_ID` in `backend/.env`. With neither configured, only development can use console OTP.

See [RUN_ON_PHONE.md](RUN_ON_PHONE.md) for local USB setup and [DEPLOY.md](docs/DEPLOY.md) for production and Play review.

For the Play build, use Flutter 3.50.1 and JDK 17. See [Android release setup](docs/ANDROID_RELEASE.md) for production API config, upload signing, and bundle verification.

> Secrets (`.env` files) are git-ignored and must never be committed.
