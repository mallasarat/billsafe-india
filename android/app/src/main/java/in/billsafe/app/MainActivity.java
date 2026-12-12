package in.billsafe.app;

import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.MutableContextWrapper;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.provider.CalendarContract;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.util.Base64;
import android.util.Patterns;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import androidx.core.content.IntentCompat;
import androidx.credentials.ClearCredentialStateRequest;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.ClearCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.WebViewListener;
import com.google.android.libraries.identity.googleid.GetGoogleIdOption;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Locale;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private static final String DEFAULT_APP_SCHEME = "https";
    private static final String DEFAULT_APP_HOST = "localhost";
    private static final int MAX_SHARED_FILES = 6;
    private static final int MAX_FILE_BYTES = 15 * 1024 * 1024;
    private static final int MAX_TITLE_LENGTH = 160;
    private static final int MAX_DESCRIPTION_LENGTH = 2000;
    private static final int MAX_EMAIL_LENGTH = 254;
    private static final int MAX_SUBJECT_LENGTH = 200;
    private static final int MAX_BODY_LENGTH = 8000;
    private static final int MAX_CLIENT_ID_LENGTH = 256;

    private static final Pattern ISO_DATE_PATTERN = Pattern.compile("^\\d{4}-\\d{2}-\\d{2}$");
    private static final Pattern GOOGLE_CLIENT_ID_PATTERN = Pattern.compile(
        "^[a-zA-Z0-9._-]+\\.apps\\.googleusercontent\\.com$"
    );

    private volatile boolean isPageLoaded = false;
    private volatile boolean isTrustedOriginLoaded = false;
    private String pendingShareJs = null;
    private CredentialManager credentialManager = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        bridgeBuilder.addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView webView) {
                String url = webView != null ? webView.getUrl() : null;
                if (url != null && !"about:blank".equals(url)) {
                    isPageLoaded = false;
                    isTrustedOriginLoaded = isTrustedAppUrl(url);
                }
            }

            @Override
            public void onPageLoaded(WebView webView) {
                String url = webView != null ? webView.getUrl() : null;
                if (url == null || "about:blank".equals(url)) {
                    return;
                }
                boolean trusted = isTrustedAppUrl(url);
                isTrustedOriginLoaded = trusted;
                if (!trusted) {
                    isPageLoaded = false;
                    webView.stopLoading();
                    webView.loadUrl(getExpectedAppOriginUrl());
                    return;
                }
                isPageLoaded = true;
                if (pendingShareJs != null && getBridge() != null) {
                    String js = pendingShareJs;
                    pendingShareJs = null;
                    getBridge().eval(js, null);
                }
            }
        });
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        credentialManager = CredentialManager.create(this);

        Bridge bridge = getBridge();
        if (bridge != null && bridge.getWebView() != null) {
            WebView webView = bridge.getWebView();
            hardenWebViewSettings(webView);
            bridge.setWebViewClient(new HardenedBridgeWebViewClient(bridge));
            webView.addJavascriptInterface(new BillSafeNativeBridge(), "BillSafeNative");
        }
        handleShareIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleShareIntent(intent);
    }

    private String getExpectedAppOriginUrl() {
        Bridge bridge = getBridge();
        if (bridge != null && bridge.getAppUrl() != null && !bridge.getAppUrl().isEmpty()) {
            Uri parsed = Uri.parse(bridge.getAppUrl());
            if (isTrustedAppUri(parsed)) {
                return parsed.getScheme() + "://" + parsed.getHost() + "/";
            }
        }
        return DEFAULT_APP_SCHEME + "://" + DEFAULT_APP_HOST + "/";
    }

    private boolean isTrustedAppUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return false;
        try {
            return isTrustedAppUri(Uri.parse(rawUrl));
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean isTrustedAppUri(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        String host = uri.getHost();
        if (scheme == null || host == null) return false;

        String expectedScheme = DEFAULT_APP_SCHEME;
        String expectedHost = DEFAULT_APP_HOST;
        Bridge bridge = getBridge();
        if (bridge != null) {
            if (bridge.getScheme() != null && !bridge.getScheme().isEmpty()) {
                expectedScheme = bridge.getScheme();
            }
            if (bridge.getHost() != null && !bridge.getHost().isEmpty()) {
                expectedHost = bridge.getHost();
            }
        }
        return (
            expectedScheme.equalsIgnoreCase(scheme) &&
            expectedHost.equalsIgnoreCase(host) &&
            uri.getUserInfo() == null &&
            uri.getPort() == -1
        );
    }

    private boolean isTrustedWebViewOnUiThread() {
        Bridge bridge = getBridge();
        if (bridge == null || bridge.getWebView() == null) return false;
        return isTrustedAppUrl(bridge.getWebView().getUrl());
    }

    @SuppressWarnings("deprecation")
    private void hardenWebViewSettings(WebView webView) {
        webView.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        WebSettings settings = webView.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setGeolocationEnabled(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSaveFormData(false);
        settings.setSafeBrowsingEnabled(true);
    }

    private final class HardenedBridgeWebViewClient extends BridgeWebViewClient {

        HardenedBridgeWebViewClient(Bridge bridge) {
            super(bridge);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request != null ? request.getUrl() : null;
            if (url == null) return true;

            if (isTrustedAppUri(url)) {
                return super.shouldOverrideUrlLoading(view, request);
            }

            if (!request.isForMainFrame()) {
                return true;
            }

            String scheme = url.getScheme() != null
                ? url.getScheme().toLowerCase(Locale.ROOT)
                : "";
            if (!"https".equals(scheme) && !"http".equals(scheme)) {
                return true;
            }
            return super.shouldOverrideUrlLoading(view, request);
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            if (url != null && !"about:blank".equals(url) && !isTrustedAppUrl(url)) {
                isTrustedOriginLoaded = false;
                view.stopLoading();
                view.loadUrl(getExpectedAppOriginUrl());
                return;
            }
            super.onPageStarted(view, url, favicon);
        }
    }

    private static String sanitizeSingleLineText(String raw, int maxLen) {
        if (raw == null) return "";
        String cleaned = raw.replaceAll("[\\p{Cntrl}]+", " ").trim();
        return cleaned.length() > maxLen ? cleaned.substring(0, maxLen) : cleaned;
    }

    private static String sanitizeMultiLineText(String raw, int maxLen) {
        if (raw == null) return "";
        StringBuilder sb = new StringBuilder(Math.min(raw.length(), maxLen));
        for (int i = 0; i < raw.length() && sb.length() < maxLen; i++) {
            char ch = raw.charAt(i);
            if (ch == '\n' || ch == '\t' || (ch >= 0x20 && ch != 0x7F)) {
                sb.append(ch);
            }
        }
        return sb.toString().trim();
    }

    private static String sanitizeIncomingDisplayName(String rawName, String fallback) {
        if (rawName == null || rawName.trim().isEmpty()) return fallback;
        String cleaned = rawName.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
        while (cleaned.startsWith(".")) {
            cleaned = cleaned.substring(1);
        }
        if (cleaned.isEmpty()) return fallback;
        return cleaned.length() > 120 ? cleaned.substring(0, 120) : cleaned;
    }

    /**
     * Minimal, origin-locked native bridge for OS capabilities without installed
     * Capacitor plugins (Calendar insert, Gmail intent, Credential Manager, Battery settings).
     * File saving and sharing use official @capacitor/filesystem and @capacitor/share plugins.
     */
    @SuppressWarnings("unused")
    private final class BillSafeNativeBridge {

        @JavascriptInterface
        public boolean scheduleCalendarEvent(String title, String description, String dateIso) {
            if (!isTrustedOriginLoaded || dateIso == null) return false;
            String normalizedDate = sanitizeSingleLineText(dateIso, 16);
            if (!ISO_DATE_PATTERN.matcher(normalizedDate).matches()) {
                return false;
            }
            try {
                LocalDate localDate = LocalDate.parse(normalizedDate);
                if (localDate.getYear() < 1970 || localDate.getYear() > 2100) {
                    return false;
                }
                long startMillis = localDate
                    .atStartOfDay(ZoneId.systemDefault())
                    .toInstant()
                    .toEpochMilli();
                long endMillis = localDate
                    .plusDays(1)
                    .atStartOfDay(ZoneId.systemDefault())
                    .toInstant()
                    .toEpochMilli();
                String safeTitle = sanitizeSingleLineText(title, MAX_TITLE_LENGTH);
                if (safeTitle.isEmpty()) safeTitle = "BillSafe Deadline";
                String safeDescription = sanitizeMultiLineText(description, MAX_DESCRIPTION_LENGTH);

                Intent calendarIntent = new Intent(Intent.ACTION_INSERT)
                    .setData(CalendarContract.Events.CONTENT_URI)
                    .putExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, true)
                    .putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, startMillis)
                    .putExtra(CalendarContract.EXTRA_EVENT_END_TIME, endMillis)
                    .putExtra(CalendarContract.Events.TITLE, safeTitle)
                    .putExtra(CalendarContract.Events.DESCRIPTION, safeDescription);
                if (calendarIntent.resolveActivity(getPackageManager()) == null) {
                    return false;
                }
                runOnUiThread(() -> {
                    if (!isTrustedWebViewOnUiThread()) return;
                    try {
                        startActivity(calendarIntent);
                    } catch (ActivityNotFoundException ignored) {
                        // Ignore if no calendar app is installed
                    }
                });
                return true;
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean sendFeedbackGmail(String toEmail, String subject, String body) {
            if (!isTrustedOriginLoaded) return false;
            String safeTo = sanitizeSingleLineText(toEmail, MAX_EMAIL_LENGTH);
            if (safeTo.isEmpty() || !Patterns.EMAIL_ADDRESS.matcher(safeTo).matches()) {
                return false;
            }
            String safeSubject = sanitizeSingleLineText(subject, MAX_SUBJECT_LENGTH);
            String safeBody = sanitizeMultiLineText(body, MAX_BODY_LENGTH);

            Intent gmailIntent = new Intent(Intent.ACTION_SENDTO);
            gmailIntent.setData(Uri.parse("mailto:"));
            gmailIntent.setPackage("com.google.android.gm");
            gmailIntent.putExtra(Intent.EXTRA_EMAIL, new String[]{ safeTo });
            gmailIntent.putExtra(Intent.EXTRA_SUBJECT, safeSubject);
            gmailIntent.putExtra(Intent.EXTRA_TEXT, safeBody);

            if (gmailIntent.resolveActivity(getPackageManager()) != null) {
                runOnUiThread(() -> {
                    if (!isTrustedWebViewOnUiThread()) return;
                    try {
                        startActivity(gmailIntent);
                    } catch (ActivityNotFoundException ignored) {
                        // Ignore if Gmail is unavailable
                    }
                });
                return true;
            }

            Intent emailFallback = new Intent(Intent.ACTION_SENDTO);
            emailFallback.setData(Uri.parse("mailto:"));
            emailFallback.putExtra(Intent.EXTRA_EMAIL, new String[]{ safeTo });
            emailFallback.putExtra(Intent.EXTRA_SUBJECT, safeSubject);
            emailFallback.putExtra(Intent.EXTRA_TEXT, safeBody);

            if (emailFallback.resolveActivity(getPackageManager()) != null) {
                runOnUiThread(() -> {
                    if (!isTrustedWebViewOnUiThread()) return;
                    try {
                        startActivity(Intent.createChooser(emailFallback, "Send Feedback via Gmail"));
                    } catch (ActivityNotFoundException ignored) {
                        // Ignore if no email app is installed
                    }
                });
                return true;
            }

            return false;
        }

        @JavascriptInterface
        public boolean signInWithGoogle(String serverClientId) {
            if (!isTrustedOriginLoaded) return false;
            String trimmedClientId = sanitizeSingleLineText(serverClientId, MAX_CLIENT_ID_LENGTH);
            if (
                trimmedClientId.isEmpty() ||
                !GOOGLE_CLIENT_ID_PATTERN.matcher(trimmedClientId).matches()
            ) {
                dispatchGoogleSignInResult(null, "Google Web Client ID is invalid or not configured.");
                return false;
            }
            runOnUiThread(() -> {
                if (!isTrustedWebViewOnUiThread()) return;
                launchGoogleCredentialRequest(trimmedClientId, true);
            });
            return true;
        }

        @JavascriptInterface
        public void signOutGoogle() {
            if (!isTrustedOriginLoaded || credentialManager == null) return;
            runOnUiThread(() -> {
                if (!isTrustedWebViewOnUiThread()) return;
                credentialManager.clearCredentialStateAsync(
                    new ClearCredentialStateRequest(),
                    null,
                    ContextCompat.getMainExecutor(MainActivity.this),
                    new CredentialManagerCallback<>() {
                        @Override
                        public void onResult(Void result) {
                            // Credential state cleared cleanly
                        }

                        @Override
                        public void onError(@NonNull ClearCredentialException e) {
                            // Ignore non-fatal clear state failures
                        }
                    }
                );
            });
        }

        @JavascriptInterface
        public boolean openBatteryOptimizationSettings() {
            if (!isTrustedOriginLoaded) return false;
            Intent batteryIntent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            batteryIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (batteryIntent.resolveActivity(getPackageManager()) != null) {
                runOnUiThread(() -> {
                    if (!isTrustedWebViewOnUiThread()) return;
                    try {
                        startActivity(batteryIntent);
                    } catch (ActivityNotFoundException ignored) {
                        // Fall through silently
                    }
                });
                return true;
            }

            Intent appDetailsIntent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            appDetailsIntent.setData(Uri.fromParts("package", getPackageName(), null));
            appDetailsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (appDetailsIntent.resolveActivity(getPackageManager()) != null) {
                runOnUiThread(() -> {
                    if (!isTrustedWebViewOnUiThread()) return;
                    try {
                        startActivity(appDetailsIntent);
                    } catch (ActivityNotFoundException ignored) {
                        // Ignore if settings unavailable
                    }
                });
                return true;
            }

            return false;
        }
    }

    private void launchGoogleCredentialRequest(String serverClientId, boolean authorizedOnlyFirst) {
        if (credentialManager == null) {
            credentialManager = CredentialManager.create(this);
        }
        GetCredentialRequest.Builder requestBuilder = new GetCredentialRequest.Builder();
        if (authorizedOnlyFirst) {
            GetGoogleIdOption googleIdOption = new GetGoogleIdOption.Builder()
                .setFilterByAuthorizedAccounts(true)
                .setAutoSelectEnabled(true)
                .setServerClientId(serverClientId)
                .build();
            requestBuilder.addCredentialOption(googleIdOption);
        } else {
            GetSignInWithGoogleOption signInWithGoogleOption =
                new GetSignInWithGoogleOption.Builder(serverClientId).build();
            requestBuilder.addCredentialOption(signInWithGoogleOption);
        }

        credentialManager.getCredentialAsync(
            new MutableContextWrapper(this),
            requestBuilder.build(),
            null,
            ContextCompat.getMainExecutor(this),
            new CredentialManagerCallback<>() {
                @Override
                public void onResult(GetCredentialResponse result) {
                    Credential credential = result.getCredential();
                    if (
                        credential instanceof CustomCredential &&
                        GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())
                    ) {
                        try {
                            GoogleIdTokenCredential googleIdTokenCredential =
                                GoogleIdTokenCredential.createFrom(credential.getData());
                            dispatchGoogleSignInResult(googleIdTokenCredential.getIdToken(), null);
                        } catch (Exception ex) {
                            dispatchGoogleSignInResult(null, "Failed to parse Google ID token.");
                        }
                    } else {
                        dispatchGoogleSignInResult(null, "Unexpected credential type returned.");
                    }
                }

                @Override
                public void onError(@NonNull GetCredentialException e) {
                    if (authorizedOnlyFirst && e instanceof NoCredentialException) {
                        launchGoogleCredentialRequest(serverClientId, false);
                        return;
                    }
                    if (e instanceof GetCredentialCancellationException) {
                        dispatchGoogleSignInResult(null, "Google Sign-In was cancelled.");
                        return;
                    }
                    String msg = e.getMessage();
                    dispatchGoogleSignInResult(
                        null,
                        (msg != null && !msg.trim().isEmpty()) ? msg : "Google Sign-In failed on device."
                    );
                }
            }
        );
    }

    private void dispatchGoogleSignInResult(String idToken, String errorMessage) {
        if (getBridge() == null) return;
        try {
            JSONObject payload = new JSONObject();
            if (idToken != null && !idToken.isEmpty()) {
                payload.put("idToken", idToken);
            }
            if (errorMessage != null && !errorMessage.isEmpty()) {
                payload.put("error", errorMessage);
            }
            String serialized = JSONObject.quote(payload.toString());
            String js =
                "(function(){var d=JSON.parse(" +
                serialized +
                ");window.dispatchEvent(new CustomEvent('billsafeGoogleSignInResult',{detail:d}));})();";
            runOnUiThread(() -> {
                if (getBridge() != null && isTrustedWebViewOnUiThread()) {
                    getBridge().eval(js, null);
                }
            });
        } catch (Exception ignored) {
            // Avoid crashing if JSON serialization or bridge eval fails
        }
    }

    private void handleShareIntent(Intent intent) {
        if (intent == null || getBridge() == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            return;
        }

        ArrayList<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri single = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri.class);
            if (single != null) uris.add(single);
        } else {
            ArrayList<Uri> multi = IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri.class);
            if (multi != null) uris.addAll(multi);
        }

        if (uris.isEmpty()) return;

        try {
            JSONArray filesJson = new JSONArray();
            ContentResolver resolver = getContentResolver();
            int limit = Math.min(uris.size(), MAX_SHARED_FILES);

            for (int i = 0; i < limit; i++) {
                Uri uri = uris.get(i);
                if (uri == null) continue;
                String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(Locale.ROOT) : "";
                if (!"content".equals(scheme) && !"file".equals(scheme)) {
                    continue;
                }
                String mime = resolver.getType(uri);
                if (mime == null) mime = "application/octet-stream";
                mime = sanitizeSingleLineText(mime, 100);
                String name = sanitizeIncomingDisplayName(
                    resolveDisplayName(resolver, uri, "shared-" + i),
                    "shared-" + i
                );
                byte[] bytes = readUriBytes(resolver, uri);
                if (bytes == null || bytes.length == 0) continue;

                JSONObject fileObj = new JSONObject();
                fileObj.put("name", name);
                fileObj.put("type", mime);
                fileObj.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                filesJson.put(fileObj);
            }

            if (filesJson.length() == 0) return;

            JSONObject payload = new JSONObject();
            String subject = sanitizeSingleLineText(intent.getStringExtra(Intent.EXTRA_SUBJECT), MAX_SUBJECT_LENGTH);
            String text = sanitizeMultiLineText(intent.getStringExtra(Intent.EXTRA_TEXT), MAX_DESCRIPTION_LENGTH);
            payload.put("title", subject);
            payload.put("text", text);
            payload.put("files", filesJson);

            String serialized = JSONObject.quote(payload.toString());
            String js =
                "(function(){var p=JSON.parse(" +
                serialized +
                ");window.__BILLSAFE_PENDING_SHARE__=p;" +
                "window.dispatchEvent(new CustomEvent('billsafeShareReceived',{detail:p}));})();";
            if (isPageLoaded && isTrustedOriginLoaded) {
                pendingShareJs = null;
                getBridge().eval(js, null);
            } else {
                pendingShareJs = js;
            }
        } catch (Exception ignored) {
            // Never crash activity if an external app passes an unreadable URI
        }
    }

    private String resolveDisplayName(ContentResolver resolver, Uri uri, String fallback) {
        try (Cursor cursor = resolver.query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String name = cursor.getString(idx);
                    if (name != null && !name.isEmpty()) return name;
                }
            }
        } catch (Exception ignored) {
        }
        return fallback;
    }

    private byte[] readUriBytes(ContentResolver resolver, Uri uri) {
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) return null;
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int total = 0;
            while (true) {
                int read = in.read(buf);
                if (read == -1) break;
                total += read;
                if (total > MAX_FILE_BYTES) return null;
                out.write(buf, 0, read);
            }
            return out.toByteArray();
        } catch (Exception ignored) {
            return null;
        }
    }
}
