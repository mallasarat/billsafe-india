# Google Play Data Safety & Privacy Disclosures — BillSafe (`in.billsafe.app`)

Last updated: 2026-12-12  
Grievance & Privacy Contact: `grievance@billsafe.in`

---

## 1. Architecture Summary (Local-First by Default)

BillSafe is designed as a **local-first** application:

- **Default offline mode:** All bills, warranty deadlines, repair handover logs, service logs, receipt images, PDFs, and App Lock PIN hashes (`PBKDF2`/`SHA-256` salted hash) are stored strictly on-device in IndexedDB (`Dexie`). When the user has not signed in to Supabase Cloud Vault or triggered a Google Drive backup or opted in to Crash Reporting, **no personal data, bills, or images leave the device**.
- **No third-party ad SDKs or behavioral analytics:** BillSafe contains zero advertising SDKs, zero tracking pixels, and zero cross-app tracking.
- **No intermediary BillSafe backend server:** Cloud sync communicates directly with the user's configured **Supabase** project (`Auth`, `Postgres` with `user_id = auth.uid()` Row Level Security, and private `receipt-vault` `Storage` bucket), and manual backups communicate directly with the user's own **Google Drive** (`drive.file` app-created files only).

---

## 2. Google Play Data Safety Form — Data Types Collected & Processed

| Play Console Category | Data Type | Collected (Transmitted Off-Device)? | Optional or Required? | Purpose(s) | Encryption in Transit | User Deletion Control |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Personal info** | Name | **Local by default**; transmitted only if user signs in to Supabase / sends Feedback | Required locally for Vault profile; **Optional** for cloud transmission | Local vault greeting, PDF claim kits, optional feedback context | TLS 1.2+ (HTTPS) when transmitted | **Settings -> Delete All My Data** (wipes local IndexedDB + user's own Supabase rows/files) |
| **Personal info** | Email address | Only if user signs in to **Supabase Auth** (Email/Password or Google Sign-In) | **Optional** (app works 100% offline without Supabase Auth) | Account authentication & multi-device vault sync (`auth.uid()`) | TLS 1.2+ (HTTPS) | User can sign out or use **Delete All My Data** to delete cloud vault records; account deletion available via auth admin/grievance contact |
| **Personal info** | Phone number | **Local by default**; transmitted only if user includes diagnostics in Gmail feedback or syncs profile metadata | Required locally for Vault profile; **Optional** for cloud transmission | Local profile, optional Gmail bug-report diagnostics | TLS 1.2+ (HTTPS) | **Settings -> Delete All My Data** |
| **Personal info** | User IDs (`user_id`, `device_id`) | Generated locally; transmitted to **Supabase** only if signed in for sync | **Optional** (required only when cloud sync is enabled) | Row-level ownership (`user_id = auth.uid()`) and last-write-wins multi-device conflict resolution | TLS 1.2+ (HTTPS) | **Settings -> Delete All My Data** |
| **Financial & Purchase Docs** (`Documents`, `Photos`, `Other user-generated content`) | Invoices, store names, GSTIN, product names, serial/IMEI, amounts, receipt photos & PDFs | **Local by default**; transmitted **only** to user's Supabase vault (if signed in) or user's Google Drive `drive.file` (if user triggers manual backup) | **User-controlled / Optional** for cloud sync & Drive backup | Cross-device backup/restore, warranty deadline tracking, Claim Kit PDF generation | TLS 1.2+ (HTTPS); Supabase private RLS & Storage policies | **Item Hub -> Delete purchase** (soft-delete propagated via sync + hard storage deletion) & **Settings -> Delete All My Data** |
| **Files and docs** | Manual ZIP / `.ics` / Claim Kit PDF exports | Generated **on-device only** and saved/shared via OS picker (`@capacitor/filesystem` / `@capacitor/share`) | **User-triggered only** | Offline backup, calendar fallback, warranty claims | Not sent to BillSafe servers | User deletes exported files directly on device / Drive |
| **App info and performance** | Crash logs & stack traces (`@sentry/capacitor` + `@sentry/react`) | **Opt-in only** (`crashReportingEnabled = false` by default). Disabled at Android native startup via `io.sentry.auto-init=false` | **Strict Opt-in (Optional)** | App stability & crash diagnostics | TLS 1.2+ (HTTPS) | Toggle off anytime in **Settings -> Privacy & Data Controls -> Anonymous Crash Reporting** |
| **App info and performance** | Diagnostics (App version, platform, non-PII error component tag) | **Opt-in only** (only when user enables Crash Reporting and `VITE_SENTRY_DSN` is configured) | **Strict Opt-in (Optional)** | Reproducing & fixing crashes | TLS 1.2+ (HTTPS) | Toggle off anytime in **Settings** |
| **Device or other IDs** | Local `device_id` UUID | Stored locally; transmitted to Supabase sync tables when signed in | **Optional** (only for cloud sync) | Distinguishing sync origins across user's devices | TLS 1.2+ (HTTPS) | **Settings -> Delete All My Data** |

### Explicitly NOT Collected or Transmitted
- **Biometric data:** Handled strictly by the Android OS (`BiometricPrompt` via `@capgo/capacitor-native-biometric`). BillSafe never reads, stores, or transmits fingerprints or face templates.
- **App Lock PIN:** Stored only as a salted cryptographic hash (`PBKDF2`/`SHA-256`) on the local device; never transmitted off-device.
- **Precise or Approximate Location:** Disabled (`CAMERA` only; `setGeolocationEnabled(false)` in WebView).
- **Contacts, SMS, Call Logs, Microphone, Advertising ID (`AD_ID`):** Not requested and never accessed.
- **OCR Raw Receipt Images / Text:** Processed 100% locally on-device (`tesseract.js` Web Worker + `pdf-lib`); never sent to third-party OCR APIs.

---

## 3. Crash Reporting PII Scrubbing Guarantees

When a user explicitly opts in to **Anonymous Crash Reporting** (and `VITE_SENTRY_DSN` is configured):
1. Native Sentry Android auto-initialization is **disabled** in `AndroidManifest.xml` (`io.sentry.auto-init = false`) so zero data initializes or transmits before opt-in.
2. `sendDefaultPii` is hardcoded to `false` and `enableAutoSessionTracking` is `false`.
3. `beforeSend` (`scrubCrashEvent`) and `beforeBreadcrumb` (`scrubBreadcrumb`) in `src/features/telemetry/crashReporting.ts`:
   - Drop `event.user` (`email`, `username`, `ip_address`) and `console` breadcrumbs.
   - Strip HTTP request `headers`, `cookies`, `data`, query string tokens, and local user file paths.
   - Redact sensitive record keys (`productName`, `storeName`, `sellerGstin`, `invoiceNumber`, `serialOrImei`, `modelNumber`, `policyNumber`, `ocrText`, `blob`, `base64`, `token`, `appLockPinHash`, etc.).
   - Scrub regex patterns for Indian GSTINs, PANs, Aadhaar-like numbers, Indian phone numbers (`+91...`), email addresses, JWT/Bearer tokens, and `data:image/*;base64,...` strings.

---

## 4. Android Permissions Declared (`AndroidManifest.xml`)

| Permission / Feature | Purpose | Required vs Optional |
| :--- | :--- | :--- |
| `android.permission.INTERNET` | Optional Supabase Auth/Vault sync, optional Google Drive manual backup, optional opt-in Sentry crash reports | Required by OS for web requests when user uses cloud sync/backup |
| `android.permission.CAMERA` (`required="false"`) | Live viewfinder / receipt bill scanning on device | Runtime permission; app also works via file picker & Share Sheet |
| `android.permission.POST_NOTIFICATIONS` | Local offline warranty expiry & reorder reminders | Runtime permission on Android 13+; Calendar `.ics` fallback provided |
| `android.permission.RECEIVE_BOOT_COMPLETED` | Reschedules local offline warranty reminders after device reboot | Automatic via `@capacitor/local-notifications` |
| `ACTION_SEND` / `ACTION_SEND_MULTIPLE` (`image/*`, `application/pdf`) | Receives bills shared from WhatsApp, Gmail, Amazon, or Flipkart directly into local Capture screen | User-initiated Android Share Sheet only |
| `FileProvider` (`${applicationId}.fileprovider`) | Securely exports and shares user-generated Claim Kit PDFs and ZIP backups via `@capacitor/share` | User-initiated export only |

---

## 5. Google Play Console Declaration Checklist

When completing the Play Console **Data safety** form:
- Does your app collect or share any of the required user data types? **Yes** (if Supabase Auth/Sync or opt-in Sentry DSN is enabled in the Play Store build; select *Email address*, *User IDs*, *Files and docs / Photos* as *Collected -> Optional -> Account management / App functionality*, and *Crash logs / Diagnostics* if DSN is configured, marked *Optional / User-controlled*).
- Is all of the user data collected by your app encrypted in transit? **Yes** (HTTPS / TLS only; `MIXED_CONTENT_NEVER_ALLOW` enforced in WebView).
- Do you provide a way for users to request that their data is deleted? **Yes** — in-app **Settings -> Backup & Privacy Vault -> Privacy & Data Controls -> Delete All My Data** permanently deletes the signed-in user's local and cloud vault data (`auth.uid()` scoped), supplemented by grievance email (`grievance@billsafe.in`).
- Data shared with third parties for advertising or data brokers? **No**.
