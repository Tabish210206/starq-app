# Partner Dispatch

## Overview
This document describes the Partner Dispatch and Booking Status workflow implemented in Phase 6 of the STARQ MVP.

## Partner Model
The `Partner` model extends the base `User` model, acting as a profile for service partners. 
- `isActive` indicates if the partner's account is currently active on the platform.
- `status` (`AVAILABLE`, `BUSY`, `OFFLINE`) tracks their real-time dispatch availability.
- `serviceArea` allows geo-fencing (currently a string field for MVP).

## Automatic Partner Assignment
After a payment is confirmed, `AssignmentsService.autoAssign()` moves the booking to `ASSIGNMENT_PENDING` and looks for a partner who is active, online, covers the address and has no job overlapping the slot. It locks the partner row while assigning. If nobody fits, or `AUTO_ASSIGN_PARTNERS=false`, the booking waits in the admin's Requests tab.

Partners start `OFFLINE` and the app has no online switch, so auto-assignment picks only partners an admin has set online.

## Booking Status Lifecycle
| From | To | Moved by |
|---|---|---|
| `PENDING_PAYMENT`, `PAYMENT_PROCESSING`, `PAYMENT_FAILED` | `CONFIRMED` | Razorpay capture (webhook or verify, whichever is first) |
| `CONFIRMED` | `ASSIGNMENT_PENDING` | System, straight away |
| `ASSIGNMENT_PENDING` | `PARTNER_ASSIGNED` | System or admin |
| `PARTNER_ASSIGNED` | `ASSIGNMENT_PENDING` | Partner declines, or an admin removes the partner |
| `PARTNER_ASSIGNED` | `PARTNER_ON_THE_WAY` → `PARTNER_ARRIVED` | Partner |
| `PARTNER_ARRIVED` | `SERVICE_STARTED` | Partner, after 2 before photos |
| `SERVICE_STARTED` | `SERVICE_IN_PROGRESS` | Partner |
| `SERVICE_IN_PROGRESS` | `SERVICE_COMPLETED` | Partner, after 2 after photos |
| `PARTNER_ARRIVED`, `SERVICE_STARTED`, `SERVICE_IN_PROGRESS` | `SERVICE_COMPLETED` | Admin, if the partner cannot finish |
| `SERVICE_COMPLETED` | `COMPLETED` | Customer review, or admin closes it |
| Before the wash starts | `CANCELLED`, or `REFUND_PENDING` if paid | Customer (more than 90 minutes before) or admin |
| `REFUND_PENDING` | `REFUNDED` | Admin records the Razorpay refund ID |

`CUSTOMER_FEEDBACK_PENDING` is in the schema but nothing sets it.

## Partner API
Partners can access the system using their JWT token:
- `GET /partners/bookings`: Lists all active/upcoming bookings assigned to them.
- `PATCH /partners/status`: Updates their availability (`AVAILABLE`, `BUSY`, `OFFLINE`).
- `PATCH /partners/bookings/:id/status`: Updates a booking's status. Verified to strictly only allow updates if the booking is assigned to the authenticated partner.
