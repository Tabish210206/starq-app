# Admin

Access needs the `ADMIN` role (`RolesGuard`). Admins land on `AdminDashboardScreen`.

## Working a booking
Payment confirms a booking; nobody confirms it by hand. The admin's job is to assign a partner. The **Requests** tab is the queue of paid bookings with no partner, most urgent first. The server returns `adminActions` for each booking and the app shows the first one as the main button.

| Status | Admin action |
|---|---|
| `PENDING_PAYMENT`, `PAYMENT_PROCESSING`, `PAYMENT_FAILED` | Wait for payment, or cancel |
| `CONFIRMED`, `ASSIGNMENT_PENDING` | Assign. If the slot has passed: reschedule |
| `PARTNER_ASSIGNED` | Reassign, reschedule, cancel |
| `PARTNER_ON_THE_WAY` | Reassign, cancel |
| `PARTNER_ARRIVED` | Mark complete (only if the partner cannot), reassign, cancel |
| `SERVICE_STARTED`, `SERVICE_IN_PROGRESS` | Mark complete, only if the partner cannot |
| `SERVICE_COMPLETED`, `CUSTOMER_FEEDBACK_PENDING` | Close |
| `REFUND_PENDING` | Refund in Razorpay, then record the refund ID ([runbook](REFUND_RUNBOOK.md)) |
| `COMPLETED`, `CANCELLED`, `REFUNDED` | None |

`backend/src/bookings/booking-payment-view.ts` is the source of truth for actions and for `paymentStatus` (`UNPAID`, `PAID`, `UNDER_REVIEW`, `REFUND_PENDING`, `REFUNDED`, `FAILED`).

## Endpoints
- `GET /admin/bookings`, `GET /admin/bookings/:id`
- `GET /admin/partners?bookingId=` ranks partners for that slot with `isAvailableForSlot`, `conflictReason` and `coversArea`
- `PATCH /admin/bookings/:id/assign-partner`, `reassign-partner`, `reschedule` (`{ scheduledAt }`), `complete`, `cancel`

## Rules
- Assigning locks the partner row and refuses overlapping jobs, so two admins cannot double-book someone.
- Being offline or outside the area is shown but does not block a manual assignment.
- Suspending or rejecting a partner removes their role and returns jobs they have not started to the queue. Jobs already under way stay active: call the partner or customer.
- Every change notifies the customer and the partner.
