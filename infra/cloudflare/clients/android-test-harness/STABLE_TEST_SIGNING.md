# NEO stable Android test signing

This signing identity is only for the diagnostic/physical-test harness package
`com.neo.client.testharness`. It is not a production release key. Keep the
keystore and passwords private. Never commit them or paste them into chat.

## One-time owner setup

Generate a persistent PKCS#12 keystore on a trusted device. Termux example:

```sh
pkg update
pkg install openjdk-17
keytool -genkeypair -v \
  -keystore neo-test-signing.p12 \
  -storetype PKCS12 \
  -alias neo-test \
  -keyalg RSA -keysize 3072 -validity 10000
base64 -w 0 neo-test-signing.p12
```

Use a unique strong keystore password and key password. Store the keystore
file and passwords in an independent secure backup. Do not lose this key:
the Android OAuth SHA-1 and future updates to this test package depend on it.

In GitHub repository Settings -> Secrets and variables -> Actions -> New
repository secret, add:

- `NEO_ANDROID_KEYSTORE_BASE64`: complete one-line base64 output
- `NEO_ANDROID_KEYSTORE_PASSWORD`: keystore password
- `NEO_ANDROID_KEY_ALIAS`: `neo-test` (or the alias selected above)
- `NEO_ANDROID_KEY_PASSWORD`: key password

The existing non-secret repository variables `NEO_GOOGLE_WEB_CLIENT_ID` and
`CLOUDFLARE_WORKERS_SUBDOMAIN` are also required. Do not create or change the
Web OAuth client for this setup.

## Build and register OAuth identity

Run the manual GitHub Actions workflow **NEO stable Android physical-test APK**
from branch `neo/encrypted-memory-payload-v1`. It must complete successfully.
The job prints the verified APK certificate SHA-1 and SHA-256 and uploads the
stable-signed APK artifact. Record the SHA-1 exactly.

In Google Cloud Console -> APIs & Services -> Credentials, create a new OAuth
client with application type **Android**, package name
`com.neo.client.testharness`, and the SHA-1 printed by that successful run.
Do not edit or delete the existing `NEO Browser Alpha` Web OAuth client.
Download and install the `app-physicalTest.apk` from that same workflow run.
Do not install the ordinary CI debug APK for this OAuth test.

## Acceptance

1. Re-run the manual workflow after signing setup; confirm the SHA-1 is
   identical to the first successful run.
2. Confirm the Android OAuth client package and SHA-1 match exactly.
3. Install the stable-signed APK on the physical OnePlus device and retry the
   explicit Google sign-in flow.
4. Treat OAuth as unverified until a successful ID-token exchange and NEO
   device enrollment are observed. This signing setup alone does not prove
   Google sign-in works.

No Worker deployment, D1 migration, cloud-memory write, or PR merge is part of
this procedure.
