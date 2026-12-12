# Preserve file/line metadata for mapped release crash stack traces
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# Keep WebView JS bridge methods & BillSafe native components
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class in.billsafe.app.MainActivity { *; }
-keep class in.billsafe.app.MainActivity$BillSafeNativeBridge { *; }
-keep class in.billsafe.app.ReminderUpdateReceiver { *; }

# Keep Capacitor plugins instantiated reflectively via @CapacitorPlugin / Bridge
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.PluginMethod <methods>;
}
-keep class * extends com.getcapacitor.Plugin { *; }
