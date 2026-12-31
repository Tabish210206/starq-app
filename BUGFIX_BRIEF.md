# STARQ bug-fix round (January)

Branch `starq-bugfix-jan`, cut from `starq-play-release` (69193e4), which is the code behind the
build now live on the Play Store. Work only in this worktree: `~/cloned_repos/starq-wt-bugfix`.
Flutter app in `lib/`, NestJS + Prisma backend in `backend/`, Render config in `render.yaml`.
Read the existing docs first (`docs/BOOKINGS.md`, `docs/ADMIN_OPS.md`, `docs/PARTNER_DISPATCH.md`,
`docs/PAYMENTS_RAZORPAY.md`, `docs/PUSH_NOTIFICATIONS.md`) and verify them against the code.

The owner reported four critical bugs from real use. Fix all four, end to end, then audit for others.

## 1. No confirmation after a customer books and pays

After payment is confirmed (Razorpay verify and the webhook path, whichever lands first, exactly once),
the customer gets nothing. Required:
- In-app: a clear "Booking confirmed" result screen after checkout, and an entry in the app's
  notifications list.
- Push notification (FCM via `backend/src/notifications`). Find out why nothing arrives today: token
  registration from the app, Firebase env on the server, the trigger itself. Fix what's in code; list
  what needs config.
- SMS: reuse the existing SMS provider (DiOTP, used for OTP). Booking-confirmation SMS in India needs a
  DLT-approved template, so build it behind config (template id, sender) and do nothing if unset.
- Email: add a provider behind config (SMTP via nodemailer is fine), sent only if the customer has an
  email. Skip quietly when unconfigured; never fail the booking or payment because a notification failed.
- The same channels for later status changes that matter to the customer: partner assigned, partner on
  the way, service completed, booking cancelled or refunded.
- Idempotent: a retried webhook or a second verify must not send duplicates.

## 2. Admin panel: confirming bookings and assigning a service person is unclear

Review the whole booking lifecycle on both sides and make it one coherent flow:
- Write down the booking state machine as it exists (statuses, who moves each step, from where), find
  the gaps and dead ends, then fix it. Every status must have an obvious next action for the admin.
- Admin dashboard (`lib/features/admin/`, `backend/src/admin/`, `backend/src/assignments/`): a clear
  queue of new paid bookings needing action, a booking detail view, and one obvious way to confirm and
  to assign or reassign a partner (show available partners for that slot and area, prevent double
  booking a partner). Show payment status on every booking.
- The partner gets notified when assigned (push + in-app), and the customer sees the update (item 1).
- Customer side: the booking screens must show the real current status and next step at all times.

## 3. App content hidden behind the Android navigation buttons

With 3-button navigation (and gesture navigation), the app's bottom navbar and bottom buttons sit behind
the system navigation bar. targetSdk is 36, so edge-to-edge is enforced. Fix it app-wide, not per
screen: system UI mode and bottom insets (SafeArea / MediaQuery padding / viewPadding) for the main
scaffold, bottom nav, every bottom-pinned button and sheet, in customer, partner and admin screens.
Verify both 3-button and gesture navigation, and a phone with a tall bottom inset.

## 4. No indication when a payment succeeds or money is credited

Money moves correctly (charge, wallet/rewards/partner earnings), but nobody is told. Add: a payment
success state with amount and receipt details in the app, an in-app + push notification for the
customer ("Payment of ₹X received for booking STRQ-…"), refund notifications, and for partners a
notification when earnings are credited. Payment history should show each transaction's status.

## After the four: audit

Go through every customer, partner and admin flow and list the other bugs you find in
`docs/BUGFIX_JAN_AUDIT.md`, ranked critical / high / medium / low, each with where it is and how to
reproduce. Fix critical and high ones that need no decision from the client; list the rest with a
recommendation.

## Rules

- Tests for every fix (backend Jest; Flutter widget tests where practical), including the
  duplicate-webhook and "notification provider down" cases. Run the full backend and Flutter suites at
  the end; report the counts.
- Run heavy commands (test suites, builds, Postgres) under a memory cap, for example
  `systemd-run --user --scope -p MemoryMax=3G -- <cmd>`. A runaway process in this session once killed
  every agent on the machine. Disk is tight (about 12 GB free): clean Flutter build outputs you create.
- Never touch production: no deploys to Render, no Play Console, no live Razorpay calls, no real SMS or
  email to anyone. Use a local Postgres container and fake providers in tests.
- Commit in small, clear commits on this branch. Do not push and do not merge into other branches.
- Write `docs/BUGFIX_JAN.md` at the end: what each fix does in plain words, what config the owner must
  set (env var names, DLT template, Firebase, SMTP), how to test it on a phone, and what's left.
- If something needs a decision from the owner, note it and carry on with the rest.
