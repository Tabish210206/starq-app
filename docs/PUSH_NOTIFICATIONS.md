# Notifications

One call, `NotificationsService.sendNotification`, saves the message in the app's list and then tries push, SMS and email. It never throws, so a provider that is down cannot fail a booking or payment. Booking wording and channels live in `backend/src/notifications/booking-events.ts`.

## Channels
| Channel | Used for | Off unless |
|---|---|---|
| In-app list (`Notification`) | Everything | Always on |
| Push (`push.provider.ts`) | Everything | `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` |
| SMS (`booking-sms.provider.ts`) | Customer: confirmed, partner assigned, on the way, completed, rescheduled, cancelled, refunded | `DIOTP_API_KEY` and all of `BOOKING_SMS_URL`, `BOOKING_SMS_TEMPLATE_ID`, `BOOKING_SMS_SENDER_ID` |
| Email (`mail.provider.ts`) | Same as SMS, if the customer has a real email address | `SMTP_HOST` and `MAIL_FROM` (`SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` as the provider needs) |

## Once only
`Notification.dedupeKey` is unique, and saving the row is the claim to send. A repeated webhook, a second verify call or two servers racing send nothing extra. A replay within 24 hours of payment sends a confirmation that was lost because the server stopped.

## Endpoints
- `GET /notifications`, `PATCH /notifications/:id/read`, `PATCH /notifications/read-all`
- `POST /notifications/device-token` `{ token, platform }` after sign-in, `DELETE /notifications/device-token` `{ token }` before sign-out. Tokens that Firebase rejects are deleted.

## App
- `lib/features/notifications/`: list, bell with unread count, and `PushService`.
- Push needs four public values in the app's `.env`: `FIREBASE_API_KEY`, `FIREBASE_APP_ID`, `FIREBASE_SENDER_ID`, `FIREBASE_PROJECT_ID`. No `google-services.json` is used. Without them, the list still works. Android only.
- The Android channel ID `starq_updates` must match in `MainActivity.kt` and `push.provider.ts`.
- Tapping a message opens the booking (customer, admin) or the partner dashboard (jobs).
