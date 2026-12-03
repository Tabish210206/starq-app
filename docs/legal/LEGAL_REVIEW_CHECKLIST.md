# STARQ legal release checklist

## Owner actions

- Supply the verified legal publisher name, registered address, applicable court location, and policy effective date. Have counsel approve the terms, consent, privacy and account-deletion process against applicable Indian law.
- Supply and staff a monitored support email and phone plus the grievance officer’s name and mailbox. Confirm the in-app support contact values match approved contact channels. Test a deletion request from a logged-out device through confirmation.
- Confirm the production hosting/storage processor and active verification SMS provider, the SDK and processor data disclosures, the lawful retention period for financial records, and the restricted backup expiry. Put the approved retention schedule into operation; do not claim automatic ageing of financial records.
- Resolve the current public Nominatim address autocomplete and personal-address/coordinate use before launch; it conflicts with the [Nominatim Usage Policy](https://operations.osmfoundation.org/policies/nominatim/). Update the policy and Data safety answers to match the actual replacement or disabled lookup.
- Generate and publish the finalized static directory on a publisher-controlled HTTPS host. Supply the public `privacy.html` and `delete-account.html` URLs for Play Console. Build the app with `--dart-define=PRIVACY_POLICY_URL=<full public HTTPS privacy.html URL>` and open it from the installed release.
- Reconcile the manual Razorpay refund procedure with the final paid-booking flow and name the operator(s). Finalize Play Console declarations using [PLAY_DATA_SAFETY.md](../PLAY_DATA_SAFETY.md) and the shipped artifact.

## Publish the legal pages

`node generate_legal_site.js [output-directory]` creates `legal-site/` by default, or writes to the supplied directory. The source is `docs/legal/`; `docs/public_legal/` is a checked-in, unfilled preview (`node generate_legal_site.js docs/public_legal`). Do not publish a preview. No web framework, rewrite rules or login are required; upload the entire finalized directory, keeping the relative filenames.

Set these public values in the generator’s environment. Do not supply provider keys, actual user details, or server secrets.

| Variables | Owner provides |
| --- | --- |
| `LEGAL_ENTITY_NAME`, `LEGAL_REGISTERED_ADDRESS`, `LEGAL_JURISDICTION`, `LEGAL_EFFECTIVE_DATE` | Approved publisher and policy details |
| `LEGAL_SUPPORT_EMAIL`, `LEGAL_SUPPORT_PHONE`, `LEGAL_GRIEVANCE_OFFICER`, `LEGAL_GRIEVANCE_EMAIL` | Staffed contact channels and officer name |
| `LEGAL_HOSTING_PROVIDER`, `LEGAL_SMS_PROVIDER` | Providers actually configured |
| `LEGAL_FINANCIAL_RETENTION`, `LEGAL_BACKUP_RETENTION` | Plain-language timing and any required exceptions |

In a clean browser, open the privacy and deletion URLs directly, follow the links between pages, and use the deletion email link. Confirm the final pages are publicly reachable without signing in or requiring a location, have no publication preview notice or placeholders, and name the same publisher as the app listing.

## Handling an off-app deletion request

1. Verify account ownership through an approved support workflow. Do not request passwords, one-time codes, identity documents or card details by email. Find the original internal account ID; never delete by an unverified mailbox claim.
2. Resolve active bookings, assigned jobs and unsettled charges through existing operations first. Keep refund work tied to the order or booking reference, without retaining the deleted profile.
3. On the service host with the same PostgreSQL and `SECURE_DOCS_DIR`, run from `backend/`: `npm exec -- ts-node scripts/delete-account.ts <verified-account-id>`. A storage or database error is not success; investigate and retry before confirming. The command refuses to run if `SECURE_DOCS_DIR` is not an existing directory. It cannot detect an empty or wrong mount, so do not run it from such a host.
4. Where relevant, route requests to processors (payment, SMS, hosting and other active vendors) under their contracts; confirm what they delete or must retain. The API does not remotely erase payment records, SMS logs, emails, or disaster-recovery backups. Apply the approved support-inbox retention and expire backups on schedule. Re-apply recorded erasures if an older backup is restored.
5. Confirm completion to the verified requester after the deletion succeeds. State retained categories and timing without including sensitive documents or credentials.

See [Account deletion and retention](ACCOUNT_RETENTION.md) for the inventory and legacy cleanup.
