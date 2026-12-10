package com.carlos.aetherdream;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.view.KeyEvent;
import android.view.WindowManager;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

/**
 * Fullscreen Fire TV launcher Activity for Aether Observatory.
 * Supports Intent extras for URL overrides, persistent configuration, and direct
 * Act / mode selection via adb or external launchers.
 */
public class MainActivity extends Activity {

    private AetherWebViewHelper webViewHelper;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Log.i(AetherWebViewHelper.TAG, "MainActivity onCreate");

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        AetherWebViewHelper.applyImmersiveFullscreen(getWindow());

        webViewHelper = new AetherWebViewHelper(this);
        setContentView(webViewHelper.getRootView());

        loadFromIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        Log.i(AetherWebViewHelper.TAG, "MainActivity onNewIntent");
        setIntent(intent);
        loadFromIntent(intent);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            AetherWebViewHelper.applyImmersiveFullscreen(getWindow());
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        AetherWebViewHelper.applyImmersiveFullscreen(getWindow());
        if (webViewHelper != null) {
            webViewHelper.onResume();
        }
    }

    @Override
    protected void onPause() {
        if (webViewHelper != null) {
            webViewHelper.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        Log.i(AetherWebViewHelper.TAG, "MainActivity onDestroy");
        if (webViewHelper != null) {
            webViewHelper.destroy();
            webViewHelper = null;
        }
        super.onDestroy();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event != null) {
            int keyCode = event.getKeyCode();
            if (keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_ESCAPE) {
                if (event.getAction() == KeyEvent.ACTION_DOWN) {
                    Log.i(AetherWebViewHelper.TAG, "Exiting MainActivity on BACK/ESCAPE");
                    finish();
                }
                return true;
            }
            if (webViewHelper != null && webViewHelper.handleKeyEvent(event)) {
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }

    private void loadFromIntent(Intent intent) {
        if (webViewHelper == null) {
            return;
        }
        String resolvedUrl = resolveUrlFromIntent(intent);
        webViewHelper.loadUrl(resolvedUrl);
    }

    private String resolveUrlFromIntent(Intent intent) {
        String baseUrl = AetherWebViewHelper.getConfiguredUrl(this);
        Bundle extras = (intent != null) ? intent.getExtras() : null;
        if (extras == null) {
            return baseUrl;
        }

        boolean shouldSave = readBooleanExtra(extras, "save", false);
        if (extras.containsKey("url")) {
            String rawUrl = readStringExtra(extras, "url");
            if (rawUrl != null && !rawUrl.isEmpty()) {
                baseUrl = rawUrl;
                if (shouldSave) {
                    AetherWebViewHelper.saveConfiguredUrl(this, baseUrl);
                }
            } else if (shouldSave) {
                AetherWebViewHelper.saveConfiguredUrl(this, null);
                baseUrl = AetherWebViewHelper.DEFAULT_URL;
            }
        }

        Map<String, String> queryOverrides = new LinkedHashMap<String, String>();

        String act = readStringExtra(extras, "act");
        if (act != null && !act.isEmpty()) {
            queryOverrides.put("act", act);
        }

        addFlagOverrideIfTrue(extras, "lock", queryOverrides);
        addFlagOverrideIfTrue(extras, "demo", queryOverrides);
        addFlagOverrideIfTrue(extras, "cascade", queryOverrides);

        return mergeQueryParams(baseUrl, queryOverrides);
    }

    private static void addFlagOverrideIfTrue(Bundle extras, String key, Map<String, String> target) {
        if (!extras.containsKey(key)) {
            return;
        }
        if (readBooleanExtra(extras, key, false)) {
            target.put(key, "true");
        }
    }

    private static String readStringExtra(Bundle extras, String key) {
        Object val = extras.get(key);
        if (val == null) {
            return null;
        }
        String str = String.valueOf(val).trim();
        return str.isEmpty() ? null : str;
    }

    private static boolean readBooleanExtra(Bundle extras, String key, boolean defaultValue) {
        Object val = extras.get(key);
        if (val == null) {
            return defaultValue;
        }
        if (val instanceof Boolean) {
            return (Boolean) val;
        }
        if (val instanceof Number) {
            return ((Number) val).intValue() != 0;
        }
        String str = String.valueOf(val).trim().toLowerCase();
        if ("true".equals(str) || "1".equals(str) || "yes".equals(str)) {
            return true;
        }
        if ("false".equals(str) || "0".equals(str) || "no".equals(str)) {
            return false;
        }
        return defaultValue;
    }

    private static String mergeQueryParams(String baseUrl, Map<String, String> overrides) {
        if (overrides.isEmpty()) {
            return baseUrl;
        }
        Uri uri = Uri.parse(baseUrl);
        Set<String> existingNames = uri.getQueryParameterNames();
        boolean hasOverlap = false;
        for (String key : overrides.keySet()) {
            if (existingNames.contains(key)) {
                hasOverlap = true;
                break;
            }
        }

        Uri.Builder builder;
        if (!hasOverlap) {
            builder = uri.buildUpon();
        } else {
            builder = uri.buildUpon().clearQuery();
            for (String name : existingNames) {
                if (!overrides.containsKey(name)) {
                    for (String val : uri.getQueryParameters(name)) {
                        builder.appendQueryParameter(name, val);
                    }
                }
            }
        }

        for (Map.Entry<String, String> entry : overrides.entrySet()) {
            builder.appendQueryParameter(entry.getKey(), entry.getValue());
        }
        return builder.build().toString();
    }
}
