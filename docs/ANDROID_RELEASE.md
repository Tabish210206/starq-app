# STARQ Android release

Use Flutter **3.50.1** (see `.fvmrc`), JDK 17, Android SDK platform 36, Build Tools 36.0.0, the NDK that Flutter 3.50.1 selects (`flutter.ndkVersion`, 28.2.13676358) and Android SDK Command-line Tools (Flutter runs its `apkanalyzer` to confirm native debug symbols were stripped; without it `flutter build appbundle` fails after Gradle succeeds). Set `JAVA_HOME` and `ANDROID_HOME` to those installations. The checked-in Gradle wrapper supplies Gradle. Flutter generates the ignored `android/local.properties`.

## Owner actions

1. Use the organization's Play Console to create STARQ with the permanent application ID **`com.starq.app`**. Enroll in [Play App Signing](https://support.google.com/googleplay/android-developer/answer/9842756) with a Google-managed app-signing key and an owner-controlled upload key. Play uses the app-signing key, not the upload key, to sign installs.
2. Create and back up the upload key outside the repository. Run `keytool` from JDK 17; enter the password at the prompt:
   ```sh
   keytool -genkeypair -v -keystore "$HOME/starq-upload.p12" -storetype PKCS12 \
     -alias starq-upload -keyalg RSA -keysize 2048 -validity 10000
   ```
   Keep the keystore and password in the owner's secure vault, with a separate encrypted recovery backup and named custodians. Never commit or share the private key. If Play requests the upload certificate, export the public certificate with `keytool -exportcert -rfc -keystore "$HOME/starq-upload.p12" -alias starq-upload -file starq-upload-cert.pem`.
3. Supply the production HTTPS API hostname and a Maps SDK for Android key restricted to `com.starq.app` and the **Play app-signing SHA-1** from Play Console → App integrity. For local builds, use a separate restricted key with the certificate of the build installed locally. Do not put server credentials in the app configuration.
4. Upload the owner-signed bundle to Play. Install it from the internal track and verify OTP, booking/checkout, Maps/tracking, and network access on mobile data without `adb reverse`. Verify location collection behavior and the Play declarations before promoting the same verified artifact to production. If replacing the bundle, bump its build number; `1` is valid only if unused for this package.

## Build and inspect

Create the ignored `android/key.properties`. Use an absolute `storeFile` path (on Windows use forward slashes) or a path relative to `android/`. PKCS12 uses the same password for the store and key.

```properties
storeFile=/absolute/private/path/starq-upload.p12
storePassword=REPLACE_WITH_VAULT_VALUE
keyAlias=starq-upload
keyPassword=REPLACE_WITH_VAULT_VALUE
```

Create the ignored `.env` in the repository root using the owner's actual API hostname in place of `YOUR_API_HOST`:

```dotenv
API_BASE_URL=https://YOUR_API_HOST/api/v1
APP_ENV=production
GOOGLE_MAPS_API_KEY=YOUR_PLAY_RESTRICTED_MAPS_KEY
```

`API_BASE_URL` and `GOOGLE_MAPS_API_KEY` (the Play-restricted key from step 3) are required; the release build embeds this key in the manifest and ignores `MAPS_API_KEY` from `android/local.properties`. `APP_ENV` (if present, `production`), `RAZORPAY_KEY_ID` (the public key ID only) and `GOOGLE_SERVER_CLIENT_ID` (the OAuth **Web** client ID that Google sign-in tokens are issued for; the backend must list the same ID in `GOOGLE_OAUTH_CLIENT_IDS`) are optional. Without `GOOGLE_SERVER_CLIENT_ID`, Google sign-in fails. For push, add all four of `FIREBASE_API_KEY`, `FIREBASE_APP_ID`, `FIREBASE_SENDER_ID` and `FIREBASE_PROJECT_ID` from the Firebase console's Android app; these are public client values, never the service account. Without them the app works but gets no push. Use plain, unique `KEY=VALUE` lines without comments or quotes. The file is readable inside the bundle. Never copy `backend/.env` or put passwords, signing settings, database URLs, JWT, SMS, or payment secrets in the app's `.env`.

From the repository root:

```sh
flutter pub get --enforce-lockfile
flutter build appbundle --release
jarsigner -verify build/app/outputs/bundle/release/app-release.aab
bundletool dump manifest --bundle=build/app/outputs/bundle/release/app-release.aab --module=base
```

Confirm package, version code/name, SDK levels, merged permissions, and no cleartext opt-in. Keep the exact signed bundle and its R8 mapping (`build/app/outputs/mapping/release/mapping.txt`) for that version. A throwaway-signed bundle is local proof only; do not upload it to Play.
