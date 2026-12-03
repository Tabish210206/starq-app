# STARQ – run on your Android phone (USB)

## 0. One-time
- Phone: Settings → About phone → tap *Build number* 7× → Developer options → **USB debugging ON**.
- Connect USB, accept the "Allow USB debugging" popup. Check: `adb devices` shows your phone.

## 1. Backend (terminal 1)
```bash
cd backend
npm ci
npx prisma generate
npm run migrate
npm run start:dev              # wait for: STARQ API running on port 3000
```
Copy `backend/.env.example` to `backend/.env` and configure a local PostgreSQL URL. To create a local admin, use a separate shell in `backend/`, set `ADMIN_PASSWORD` (16+ characters, max 72 UTF-8 bytes) and run `npm run create-admin -- admin@example.com "STARQ Admin"`.

## 2. App (terminal 2)
```bash
adb reverse tcp:3000 tcp:3000  # phone's localhost:3000 -> your laptop's backend
flutter pub get
flutter run                    # pick your phone if asked
```
Run `adb reverse ...` again every time you re-plug the cable.

## 3. Try every role
| Role | How to log in | What you see |
|---|---|---|
| Customer | Create account → OTP (shown in yellow box in dev mode) | Home, Bookings, Rewards, **Help**, Profile |
| Admin | email/password from `create-admin` | Overview · Requests · Bookings · Complaints · Partners |
| Service person | Admin → Partners → **Add partner**, then log in with that email/password | My Jobs (start → arrived → start → complete), History |

Flow to test: customer books & pays → booking appears in **Admin → Requests** (or auto-assigned if a partner is online) → admin **Assign** → partner app shows job → partner completes → customer raises complaint in **Help** → admin replies in **Complaints**.

## 4. Going LIVE with Razorpay (real money)
1. Razorpay Dashboard → switch to **Live mode** (account must be KYC-activated) → Account & Settings → API Keys → Generate.
2. In `backend/.env` set
   `RAZORPAY_KEY_ID="rzp_live_..."` and `RAZORPAY_KEY_SECRET="..."`, restart backend.
3. The app automatically uses the key the backend sends – no app change needed.
4. Test with the cheapest service; refund it from the Razorpay dashboard.
5. (When deployed on a public server) Dashboard → Webhooks → `https://<server>/api/v1/payments/webhook`, events `payment.captured`, `payment.failed`, `order.paid`, and put the same secret in `RAZORPAY_WEBHOOK_SECRET`.

## 5. Real OTP SMS
With no SMS provider configured, development returns a generated OTP in the app response and shows it in the backend console. Production never uses console OTP.

Set `FAST2SMS_API_KEY` in `backend/.env` for Fast2SMS, or leave it unset and set both `MSG91_AUTH_KEY` and `MSG91_TEMPLATE_ID` for MSG91. Use an approved India-capable OTP sender/template. See [DEPLOY.md](docs/DEPLOY.md) for production.

## 6. Optional
- Google Maps on tracking screen: add `MAPS_API_KEY=AIza...` to `android/local.properties`.
- Support phone/email/WhatsApp shown in Help: edit `lib/features/support/support_config.dart`.
