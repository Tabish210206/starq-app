# STARQ launch checklist

- [ ] Provision the production HTTPS API, private PostgreSQL, storage and backups. Apply migrations and verify the hosted health endpoint. Prepare a separate database and host for Play reviewer accounts. See [Deploy the STARQ API](DEPLOY.md).
- [ ] Approve the launch catalog and service coverage. Verify staff and partner setup, real OTP delivery and address search in staging. Configure the server Geocoding key and the Android Maps key with their respective restrictions. See [Deploy the STARQ API](DEPLOY.md) and [Android release](ANDROID_RELEASE.md).
- [ ] Configure Razorpay capture and the signed webhook. Rehearse checkout recovery, cancellations and reviewed refunds before enabling live payments. See [Pilot refunds and payment review](REFUND_RUNBOOK.md).
- [ ] Finalize and publish the legal pages and staff the public account-deletion request channel. Verify the app and web deletion flows, then complete the release's Play declarations. See [Legal release checklist](legal/LEGAL_REVIEW_CHECKLIST.md) and [Play Data safety worksheet](PLAY_DATA_SAFETY.md).
- [ ] Build the owner-signed `com.starq.app` bundle using the production API URL. Install it from the Play internal track and verify reviewer sign-in, OTP, checkout and Maps on a physical device. See [Android release](ANDROID_RELEASE.md).
- [ ] If device push is in launch scope, wire up Flutter token registration and notification handling, configure Firebase and verify delivery on physical devices. The backend can persist notifications without FCM.
