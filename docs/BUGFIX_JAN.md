# January bug fixes

Branch `starq-bugfix-jan`. Nothing has been deployed, pushed or tried on a real phone. Other bugs found are in [BUGFIX_JAN_AUDIT.md](BUGFIX_JAN_AUDIT.md).

## What was fixed

### 1. No confirmation after booking and paying
**Cause:** the server tried to push to phones, but the app had never registered a phone. The bell did nothing and there was no notifications page.

**Now:** after payment the customer sees "Booking confirmed" with the amount, payment ID and next step. The same news goes to a notifications list in the app and, once set up, to push, SMS and email. They also hear when a partner is assigned, on the way and finished, and about changes, cancellations and refunds. Each message is sent once, even if Razorpay repeats itself. If a message provider is down, the booking still goes through.

### 2. Admin panel unclear
**Cause:** payment already confirms a booking, but the screen never said so. Bookings whose slot had passed, and jobs a partner never finished, had no way forward.

**Now:** each booking shows its payment status, what happens next and one main button. Admins can assign, reassign, reschedule, finish or close. The partner list shows who is free for the slot and area, and double-booking is refused. Partners and customers are told about every change. See [Admin](ADMIN_OPS.md) and the [status table](PARTNER_DISPATCH.md#booking-status-lifecycle).

### 3. Buttons hidden behind the Android navigation bar
**Cause:** new Android versions draw apps behind the system buttons.

**Now:** one wrapper keeps the whole app above them: screens, bottom menu, sheets, messages and pinned buttons.

### 4. No sign that a payment succeeded
**Now:** customers get "Payment of ₹X received for booking STQ-…", a receipt on the booking, and Profile → Payments with the status of every payment. Refunds are announced when started and when sent. Partners are told when a job is complete, with the amount earned once you set their share.

Booking numbers still start with `STQ-`, as in the live app. Your brief wrote `STRQ-`.

## What you need to set

Nothing here is required for the app to work. Each channel stays silent until it is set up. Add server values in Render → `starq-api` → Environment; Render does not ask for new ones on an existing service.

| For | Where | Values |
|---|---|---|
| Push, server | Render | `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`: Firebase → Project settings → Service accounts → Generate new private key |
| Push, app | App `.env` before building | `FIREBASE_API_KEY`, `FIREBASE_APP_ID`, `FIREBASE_SENDER_ID`, `FIREBASE_PROJECT_ID`: Firebase → Project settings → your Android app (`com.starq.app`) |
| SMS | Render | `DIOTP_API_KEY`, `BOOKING_SMS_URL`, `BOOKING_SMS_TEMPLATE_ID`, `BOOKING_SMS_SENDER_ID` |
| Email | Render | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` |
| Partner earnings | Render | `PARTNER_EARNING_PERCENT`, for example `70` |
| Assign every job by hand | Render | `AUTO_ASSIGN_PARTNERS=false` |

**SMS needs DiOTP's help first.** Their public documentation covers only login codes, so the request the server sends is a best guess. Ask them for the address and format for transactional messages, and have a developer compare it with `backend/src/notifications/booking-sms.provider.ts` before switching it on. You also need a DLT-approved sender ID and template with two variables, for example: `STARQ booking {#var#}: {#var#}. Open the STARQ app for details.` The first is the booking number and the second is the status (30 characters at most).

## Release order
1. Back up the database, then deploy the server. This adds one column to the notifications table.
2. Build and release the app. It needs the new server.
3. Before publishing with push on, update the Play Data safety form: the app now registers a device ID for push. See [PLAY_DATA_SAFETY.md](PLAY_DATA_SAFETY.md).

## Check on a phone
Use a test server and Razorpay test keys.

1. **Navigation bar:** in Android settings, switch between 3-button and gesture navigation. In each, open Home, checkout, a partner job and an admin assign sheet. Every button should be fully visible, including with the keyboard open.
2. **Booking:** book and pay. Expect the confirmation with amount and payment ID, two entries under the bell, and one push. Tap the push with the app open, in the background and closed; each should open the booking.
3. **Admin:** open Requests and assign the booking. The partner and customer should both be told. Try giving the same partner an overlapping job; it should be refused.
4. **Partner:** start the journey, arrive, add photos and finish. The customer's booking screen should follow within about 20 seconds.
5. **Refund:** cancel a paid booking as admin, refund it in Razorpay test mode and record the refund ID. Check Profile → Payments.
6. **Sign out**, then change that booking from the admin side. The phone should get no push.

## Tests
| Suite | Result |
|---|---|
| Backend, with a local Postgres | 378 passed |
| Backend, without a database | 310 passed, 68 skipped (they need Postgres) |
| Flutter | 233 passed |
| Android debug build | Built |

Navigation bar heights of 24, 48 and 96 were checked in widget tests, not on a device. Push, SMS and email were tested with stand-ins; no real message was sent. The signed release build was not made.

## Decisions for you
1. **Vouchers** take points but cannot be used at checkout. I suggest hiding them until they can.
2. **Partner share:** what percentage do partners earn? Until it is set, they see "Job completed" with no amount. There is no payout record yet.
3. **Partners going online:** they have no switch in the app, so only partners an admin has set online are assigned automatically. I suggest adding one.
4. **Refunds after a completed wash:** who can approve them, and for how long?

The remaining medium and low issues are in the [audit](BUGFIX_JAN_AUDIT.md#not-fixed).
