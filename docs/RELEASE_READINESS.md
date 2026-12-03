# STARQ Release Configuration Checklist

## Current Status Overview

- **BACKEND DEPLOYMENT**: **MANUAL** (Provision compute and configure the environment in [the deployment runbook](DEPLOY.md).)
- **DATABASE**: **MANUAL** (Provision private PostgreSQL and run `npm run migrate` before startup.)
- **RAZORPAY**: **MANUAL** (Configure owner-managed Live-mode keys and webhook before paid rollout.)
- **FIREBASE**: **MANUAL** (Requires placing `google-services.json` and `.plist` into the Flutter repo locally)
- **GOOGLE MAPS**: **MANUAL** (Requires restricting actual production Maps API keys in Google Cloud)
- **ANDROID SIGNING**: **MANUAL** (Requires generating a JKS Keystore for Google Play)
- **AAB**: **BLOCKED** locally by sandbox (Requires you to run `flutter build appbundle --release` manually)
- **HTTPS**: **MANUAL** (Requires SSL configuration on your VPS/Server)
- **CORS**: **READY** (Configured via `CORS_ORIGIN` env variable cleanly)
- **PLAY STORE**: **MANUAL** (Target the public production track once the release checks pass. Use internal testing as the fallback)

*Use the [deployment runbook](DEPLOY.md) to verify the hosted backend before setting the release API URL.*
