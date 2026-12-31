# January audit

Every customer, partner and admin flow was read end to end on this branch. The four bugs you reported are in [BUGFIX_JAN.md](BUGFIX_JAN.md); this lists what else turned up.

## Fixed

### Critical
| Problem | Where | How to see it on the old version |
|---|---|---|
| Any signed-in user could open another customer's job photos | `partners.service.ts` photo endpoints | Request photos with another booking's ID |
| Payment pending and other statuses were shown to customers as "Confirmed" | `booking_details_screen.dart` | Leave checkout before paying, then open the booking |

### High
| Problem | Where | How to see it on the old version |
|---|---|---|
| Any signed-in user could read another booking's review | `reviews.service.ts` | Request a review with another booking's ID |
| Customers could be sent the partner's location from a different job | `bookings.service.ts`, `partners.service.ts` | Give one partner two jobs and start the first |
| Points were not returned when a paid booking was cancelled | `bookings.service.ts`, `admin.service.ts` | Pay with points, then cancel |
| Two quick taps could spend the same points on two vouchers | `rewards.service.ts` | Redeem twice at once with enough points for one |
| Suspended partners kept the partner role; suspended and rejected partners kept their upcoming jobs | `admin.service.ts` | Suspend a partner who has a job tomorrow |
| Cancelling or finishing one job marked a partner free while they had another | `scheduling.ts` | Give a partner two jobs and cancel one |
| When a session expired after 7 days, every screen failed without a reason | `api_client.dart`, `auth_provider.dart` | Use the app with a token older than 7 days |
| The confirmation screen said the service was already on the way | `order_confirmed_screen.dart` | Pay for any booking |
| A failed load left booking details spinning forever, or showed a different booking | `booking_details_screen.dart` | Open a booking with no network |

### Medium
| Problem | Where |
|---|---|
| Partners with no reviews were shown as 4.8 stars and 120 jobs | `booking_model.dart` |
| "Today" totals used UTC, so early-morning jobs counted on the wrong day | `admin.service.ts`, `partners.service.ts` |
| Revenue included money owed back to customers | `admin.service.ts` |
| Leaving a review never triggered the referral reward | `reviews.service.ts` |
| The partner app shared location for jobs that had not started | `partner_provider.dart` |
| One before photo was counted as two | `partner_provider.dart` |
| Each request appeared twice in the admin Requests tab | `admin_dashboard_screen.dart` |
| An unused sample payment page with made-up data was still in the app | `/payment` route |
| The profile "Edit" button did nothing (removed) | `profile_screen.dart` |

## Not fixed

### High: need your decision
| Problem | Where and how to reproduce | Recommendation |
|---|---|---|
| Vouchers take points but cannot be used at checkout | Rewards → redeem a voucher. No checkout field accepts the code. | Hide vouchers until checkout accepts them, and return points already spent. Using points directly at checkout works. |
| No way in the app to refund a completed booking | Admin → open a completed booking. There is no refund action. | Decide who may approve these and for how long, then add a refund action. Until then, refund in Razorpay and keep a note. |
| Partners cannot go online themselves | Partner dashboard shows availability but has no switch. New partners start offline, so auto-assign skips them. | Add an online switch for approved partners. Until then, assign by hand or set partners online as admin. |

### Medium
| Problem | Where and how to reproduce | Recommendation |
|---|---|---|
| The same points can be used on two unpaid bookings, leaving a negative balance | Open checkout with points on two devices and pay both. `bookings.service.ts` | Hold points when the booking is created and release them if it is not paid |
| Addresses with no map position get a fixed point in Noida, so the map and directions can be wrong | Type an address without choosing a map result. `bookings.service.ts`, `choose_location_screen.dart` | Require a map pin before checkout |
| Services show a fixed 4.8 rating | Service list and detail screens | Show real averages, or hide the rating until there are reviews |
| Partner earnings are a message and a daily total, with no payout record | Partner dashboard | Agree the payout rules, then add an earnings ledger |
| Lists stop at 50 to 200 rows with no way to load more | Admin bookings, partner jobs, payments | Add paging before volumes reach that size |
| A partner with any future job cannot be set offline | `PATCH /partners/status` | Block only during a job |

### Low
| Problem | Where | Recommendation |
|---|---|---|
| Booking history sent to the customer includes internal notes and photo entries | `bookings.service.ts` | Send only status and time |
| Some dates use the phone's time zone, not India's | Several booking screens | Use `IstDateTime` everywhere |
| Debug builds try fixed local network addresses when the server is unreachable. Release builds do not. | `api_client.dart` | Remove them |
| The build warns that Kotlin 2.4.10 will soon be unsupported by Flutter | `android/settings.gradle*` | Upgrade with the next Flutter update |
