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
cd backend && npm install && npx prisma generate && npx prisma migrate deploy && npm run start:dev
# new terminal, phone connected
adb reverse tcp:3000 tcp:3000
flutter pub get && flutter run
```
Create an admin: `cd backend && npm run create-admin -- admin@example.com "Password123" "Admin" 9XXXXXXXXX`

See `RUN_ON_PHONE.md` for full steps, live Razorpay and SMS setup.

For the Play build, use Flutter 3.50.1 and JDK 17. See [Android release setup](docs/ANDROID_RELEASE.md) for production API config, upload signing, and bundle verification.

> Secrets (`.env` files) are git-ignored and must never be committed.
