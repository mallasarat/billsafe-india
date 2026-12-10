package in.billsafe.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.MutableContextWrapper;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.provider.CalendarContract;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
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
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import com.google.android.libraries.identity.googleid.GetGoogleIdOption;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private static final int MAX_SHARED_FILES = 6;
    private static final int MAX_FILE_BYTES = 15 * 1024 * 1024;
    private boolean isPageLoaded = false;
    private String pendingShareJs = null;
    private byte[] pendingExportBytes = null;
    private CredentialManager credentialManager = null;

    private final ActivityResultLauncher<Intent> saveDocumentLauncher =
        registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            byte[] data = pendingExportBytes;
            pendingExportBytes = null;
            if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || data == null) {
                return;
            }
            Uri uri = result.getData().getData();
            if (uri == null) return;
            try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                if (out != null) {
                    out.write(data);
                    out.flush();
                }
            } catch (Exception ignored) {
                // Ignore write error cleanly
            }
        });

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        bridgeBuilder.addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView webView) {
                String url = webView != null ? webView.getUrl() : null;
                if (url != null && !"about:blank".equals(url)) {
                    isPageLoaded = false;
                }
            }

            @Override
            public void onPageLoaded(WebView webView) {
                String url = webView != null ? webView.getUrl() : null;
                if (url == null || "about:blank".equals(url)) {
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
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().addJavascriptInterface(new BillSafeNativeBridge(), "BillSafeNative");
        }
        handleShareIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleShareIntent(intent);
    }

    private String sanitizeFileName(String rawName) {
        if (rawName == null || rawName.trim().isEmpty()) return "billsafe-export";
        String cleaned = rawName.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
        return cleaned.isEmpty() ? "billsafe-export" : cleaned;
    }

    private void launchShareIntent(byte[] bytes, String fileName, String mimeType, String title, String text) {
        try {
            File exportDir = new File(getCacheDir(), "exports");
            if (!exportDir.exists() && !exportDir.mkdirs()) {
                return;
            }
            File outFile = new File(exportDir, sanitizeFileName(fileName));
            try (FileOutputStream fos = new FileOutputStream(outFile)) {
                fos.write(bytes);
                fos.flush();
            }
            Uri contentUri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", outFile);
            String resolvedMime = (mimeType != null && !mimeType.trim().isEmpty())
                ? mimeType.split(";")[0].trim()
                : "application/octet-stream";

            Intent shareIntent = new Intent(Intent.ACTION_SEND);
            shareIntent.setType(resolvedMime);
            shareIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
            if (title != null && !title.isEmpty()) {
                shareIntent.putExtra(Intent.EXTRA_SUBJECT, title);
            }
            if (text != null && !text.isEmpty()) {
                shareIntent.putExtra(Intent.EXTRA_TEXT, text);
            }
            shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

            Intent chooser = Intent.createChooser(shareIntent, (title != null && !title.isEmpty()) ? title : "Share from BillSafe");
            startActivity(chooser);
        } catch (Exception ignored) {
            // Avoid crashing if no share target exists
        }
    }

    @SuppressWarnings("unused")
    private final class BillSafeNativeBridge {
        @JavascriptInterface
        public boolean shareFile(String base64Data, String fileName, String mimeType, String title, String text) {
            if (base64Data == null || base64Data.isEmpty()) return false;
            try {
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                runOnUiThread(() -> launchShareIntent(bytes, fileName, mimeType, title, text));
                return true;
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean saveFile(String base64Data, String fileName, String mimeType) {
            if (base64Data == null || base64Data.isEmpty()) return false;
            try {
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                String safeName = sanitizeFileName(fileName);
                String resolvedMime = (mimeType != null && !mimeType.trim().isEmpty())
                    ? mimeType.split(";")[0].trim()
                    : "application/octet-stream";
                runOnUiThread(() -> {
                    pendingExportBytes = bytes;
                    Intent createIntent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    createIntent.addCategory(Intent.CATEGORY_OPENABLE);
                    createIntent.setType(resolvedMime);
                    createIntent.putExtra(Intent.EXTRA_TITLE, safeName);
                    try {
                        saveDocumentLauncher.launch(createIntent);
                    } catch (ActivityNotFoundException ex) {
                        pendingExportBytes = null;
                        launchShareIntent(bytes, safeName, resolvedMime, safeName, "");
                    }
                });
                return true;
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean scheduleCalendarEvent(String title, String description, String dateIso) {
            if (dateIso == null || dateIso.trim().isEmpty()) return false;
            try {
                LocalDate localDate = LocalDate.parse(dateIso.trim());
                long startMillis = localDate
                    .atStartOfDay(ZoneId.systemDefault())
                    .toInstant()
                    .toEpochMilli();
                long endMillis = localDate
                    .plusDays(1)
                    .atStartOfDay(ZoneId.systemDefault())
                    .toInstant()
                    .toEpochMilli();
                Intent calendarIntent = new Intent(Intent.ACTION_INSERT)
                    .setData(CalendarContract.Events.CONTENT_URI)
                    .putExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, true)
                    .putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, startMillis)
                    .putExtra(CalendarContract.EXTRA_EVENT_END_TIME, endMillis)
                    .putExtra(
                        CalendarContract.Events.TITLE,
                        (title != null && !title.trim().isEmpty()) ? title.trim() : "BillSafe Deadline"
                    )
                    .putExtra(
                        CalendarContract.Events.DESCRIPTION,
                        description != null ? description : ""
                    );
                if (calendarIntent.resolveActivity(getPackageManager()) == null) {
                    return false;
                }
                runOnUiThread(() -> {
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
            String safeTo = toEmail != null ? toEmail.trim() : "";
            String safeSubject = subject != null ? subject : "";
            String safeBody = body != null ? body : "";

            Intent gmailIntent = new Intent(Intent.ACTION_SENDTO);
            gmailIntent.setData(Uri.parse("mailto:"));
            gmailIntent.setPackage("com.google.android.gm");
            if (!safeTo.isEmpty()) {
                gmailIntent.putExtra(Intent.EXTRA_EMAIL, new String[]{ safeTo });
            }
            gmailIntent.putExtra(Intent.EXTRA_SUBJECT, safeSubject);
            gmailIntent.putExtra(Intent.EXTRA_TEXT, safeBody);

            if (gmailIntent.resolveActivity(getPackageManager()) != null) {
                runOnUiThread(() -> {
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
            if (!safeTo.isEmpty()) {
                emailFallback.putExtra(Intent.EXTRA_EMAIL, new String[]{ safeTo });
            }
            emailFallback.putExtra(Intent.EXTRA_SUBJECT, safeSubject);
            emailFallback.putExtra(Intent.EXTRA_TEXT, safeBody);

            if (emailFallback.resolveActivity(getPackageManager()) != null) {
                runOnUiThread(() -> {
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
            if (serverClientId == null || serverClientId.trim().isEmpty()) {
                dispatchGoogleSignInResult(null, "Google Web Client ID is not configured.");
                return false;
            }
            String trimmedClientId = serverClientId.trim();
            runOnUiThread(() -> launchGoogleCredentialRequest(trimmedClientId, true));
            return true;
        }

        @JavascriptInterface
        public void signOutGoogle() {
            if (credentialManager == null) return;
            runOnUiThread(() ->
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
                )
            );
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
                if (getBridge() != null) {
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
                String mime = resolver.getType(uri);
                if (mime == null) mime = "application/octet-stream";
                String name = resolveDisplayName(resolver, uri, "shared-" + i);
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
            String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            payload.put("title", subject != null ? subject : "");
            payload.put("text", text != null ? text : "");
            payload.put("files", filesJson);

            String serialized = JSONObject.quote(payload.toString());
            String js =
                "(function(){var p=JSON.parse(" +
                serialized +
                ");window.__BILLSAFE_PENDING_SHARE__=p;" +
                "window.dispatchEvent(new CustomEvent('billsafeShareReceived',{detail:p}));})();";
            if (isPageLoaded) {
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
            int read;
            while ((read = in.read(buf)) != -1) {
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
