# Changelog

All notable architecture, reliability, security, OCR, and release improvements in BillSafe are documented in this file.

## Phase 6 — Quality, Telemetry & Release Hygiene
- **Opt-in PII-Scrubbed Crash Reporting:** Added `@sentry/capacitor@4.6.0` and `@sentry/react@10.76.2` via `src/features/telemetry/crashReporting.ts`, disabled native startup auto-init (`io.sentry.auto-init=false` in `android/app/src/main/AndroidManifest.xml`), wrapped the app in `CrashErrorBoundary`, added `crashReportingEnabled` (default `false`) to `ReminderBackupState`, and exposed an opt-in switch in `SettingsBackupScreen`. Enforced `sendDefaultPii: false` and `beforeSend` / `beforeBreadcrumb` scrubbing of GSTINs, PANs, Aadhaar IDs, phone numbers, emails, JWT/Bearer tokens, local file paths, receipt images, and product/store fields.
- **GitHub Actions CI:** Added `.github/workflows/ci.yml` running `oxlint`, `tsc --noEmit`, Vitest, Vite production build, Playwright E2E core-flow verification, and Android `assembleDebug` + `:app:lintDebug` on pushes and pull requests.
- **Playwright End-to-End Tests:** Installed `@playwright/test@1.66.0` with `playwright.config.ts` and `e2e/core-flows.spec.ts` covering bill upload & OCR extraction, field editing, warranty deadline expiry rendering, local ZIP backup export, full DPDP data wipe, and ZIP backup restore.
- **Android Release Hygiene & Play Data Safety:** Added environment-variable-driven `signingConfigs.release` (`BILLSAFE_RELEASE_*`) in `android/app/build.gradle`, hardened `android/app/proguard-rules.pro` and `.gitignore`, verified `:app:assembleRelease` R8 shrinking/minification, updated `.env.example`, and documented all collected/transmitted data types in `docs/PLAY_DATA_SAFETY.md`.

## Phase 5 — OCR Robustness & Receipt Extraction
- **Image Preprocessing (`src/features/capture/imagePreprocessor.ts`):** Added halo-free illumination normalization (`normalizeIlluminationGrayscale`), contrast measurement and stretching (`measureGrayscaleContrast`, `stretchContrastGrayscale`), `±12°` deskewing, and `'thermal'` faded-receipt mode.
- **Web Worker & Lazy Hindi OCR (`src/features/capture/ocrRunner.ts`):** Defaulted Tesseract Web Worker to `'eng'` with lazy `'eng+hin'` loading via worker `reinitialize`, normalized progress reporting, and offline fallback.
- **Indian Bill Parsing & Inline Verification (`src/features/capture/ocrParser.ts`, `src/features/capture/CaptureVerifyScreen.tsx`):** Added Devanagari numeral/keyword normalization, known retail store matching, `assessGstinInput` inline GSTIN format + mod-36 checksum feedback, confidence hints, language/thermal toggles, and progress indicator UI.

## Phase 4 — Security, Supabase Storage & Native Plugins
- **Private Supabase Vault & Storage Hardening (`supabase/schema.sql`, `src/features/supabase/supabaseSync.ts`):** Locked down the `receipt-vault` Storage bucket policies and RLS ownership (`user_id = auth.uid()`), plus sync/delete hardening.
- **Official Capacitor File/Share Plugins (`src/lib/download.ts`):** Integrated `@capacitor/filesystem@9.0.0` and `@capacitor/share@9.0.2` in place of custom JS-bridge file saving/sharing.
- **WebView & Bridge Hardening (`android/app/src/main/java/in/billsafe/app/MainActivity.java`, `android/app/capacitor.config.ts`):** Locked `BillSafeNativeBridge` origin checks, hardened `WebSettings` (`MIXED_CONTENT_NEVER_ALLOW`, disabled file/content/universal URL access and geolocation), and sanitized share-intent file metadata and inputs.

## Phase 3 — Storage Safety, Image Compression & App Lock
- **Storage Persistence & Backup Nudges (`src/features/backup/storageSafety.ts`, `src/features/vault/DashboardScreen.tsx`):** Requested browser `navigator.storage.persist()`, tracked storage quota/persistence status, and added periodic 14-day local ZIP/Drive backup reminders.
- **Client-Side Image Compression (`src/features/capture/imageCompression.ts`):** Compressed receipt photos (max `1600px`, JPEG `82%`) before local IndexedDB save and cloud upload, with an opt-in `keepOriginalImages` override in Settings.
- **App Lock (`src/features/security/appLock.ts`, `src/features/security/AppLockGateModal.tsx`):** Added salted cryptographic PIN hashing and optional `@capgo/capacitor-native-biometric@9.0.0` unlock on cold launch and configurable resume timeout.

## Phase 2 — Offline Warranty & Reorder Reminders
- **Local Notifications (`src/features/reminders/notificationScheduler.ts`, `src/features/reminders/NotificationPermissionModal.tsx`):** Integrated `@capacitor/local-notifications@9.0.0` with configurable lead times (`30/14/7/3/1` days), consumable/service reorder nudges, `.ics` / OS calendar fallback, and Android battery-optimization guidance.
- **App-Update Rescheduling (`android/app/src/main/java/in/billsafe/app/ReminderUpdateReceiver.java`, `android/app/src/main/AndroidManifest.xml`):** Added `MY_PACKAGE_REPLACED` receiver and startup/sync rescheduling hooks so scheduled local notifications survive app updates.

## Phase 1 — Local-First Bidirectional Sync & Data Model
- **Universal Sync Metadata & Outbox (`src/db/types.ts`, `src/db/schema.ts`):** Added `userId`, `deviceId`, `createdAt`, `updatedAt`, `deletedAt` soft deletes, `version`, and `serverUpdatedAt` across synced Dexie tables plus a `syncOutbox` queue (Dexie v3 migration).
- **Bidirectional Sync Engine (`src/features/supabase/syncEngine.ts`, `src/features/supabase/supabaseSync.ts`, `supabase/schema.sql`):** Implemented outbox push with exponential backoff, cursor-based incremental remote pull, per-record last-write-wins conflict resolution (`updated_at`), soft-delete propagation, and `(user_id, updated_at)` Postgres indexes with strict RLS.
- **Manual Backup Separation (`src/features/backup/googleDriveSync.ts`, `src/features/backup/zipBackup.ts`):** Separated Google Drive and ZIP exports strictly into manual archive backup/restore (`merge` mode) so manual restores never overwrite newer live cloud-synced records.
