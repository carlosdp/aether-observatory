package com.carlos.aetherdream;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewParent;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

/**
 * Shared fullscreen hardware-accelerated WebView host used by both
 * {@link AetherDreamService} and {@link MainActivity}.
 */
public final class AetherWebViewHelper {

    public static final String TAG = "AetherDream";
    public static final String PREFS_NAME = "aether_prefs";
    public static final String PREF_KEY_URL = "url";
    public static final String DEFAULT_URL =
            "https://aether-observatory.carlosdp.workers.dev/?lat=37.7749&lon=-122.4194&city=San+Francisco";

    private static final int BG_OBSIDIAN = 0xFF020409;
    private static final long RETRY_DELAY_MS = 5000L;

    private final FrameLayout rootLayout;
    private final Handler mainHandler;
    private WebView webView;

    private String targetUrl;
    private boolean showingErrorPage;
    private boolean destroyed;
    private int retryCount;

    private final Runnable retryRunnable = new Runnable() {
        @Override
        public void run() {
            if (destroyed || webView == null || targetUrl == null) {
                return;
            }
            Log.i(TAG, "Retrying Aether Observatory load (attempt " + (retryCount + 1) + "): " + targetUrl);
            showingErrorPage = false;
            webView.loadUrl(targetUrl);
        }
    };

    @SuppressLint("SetJavaScriptEnabled")
    public AetherWebViewHelper(Context context) {
        this.mainHandler = new Handler(Looper.getMainLooper());
        this.rootLayout = new FrameLayout(context);
        this.rootLayout.setBackgroundColor(BG_OBSIDIAN);
        this.rootLayout.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));

        WebView.setWebContentsDebuggingEnabled(true);

        WebView wv = new WebView(context);
        wv.setLayoutParams(new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
        ));
        wv.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        wv.setBackgroundColor(BG_OBSIDIAN);
        wv.setVerticalScrollBarEnabled(false);
        wv.setHorizontalScrollBarEnabled(false);
        wv.setOverScrollMode(View.OVER_SCROLL_NEVER);
        wv.setFocusable(true);
        wv.setFocusableInTouchMode(true);

        WebSettings settings = wv.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);

        wv.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                if (cm == null) {
                    return false;
                }
                String msg = "[JS " + cm.sourceId() + ":" + cm.lineNumber() + "] " + cm.message();
                ConsoleMessage.MessageLevel level = cm.messageLevel();
                if (level == ConsoleMessage.MessageLevel.ERROR) {
                    Log.e(TAG, msg);
                } else if (level == ConsoleMessage.MessageLevel.WARNING) {
                    Log.w(TAG, msg);
                } else if (level == ConsoleMessage.MessageLevel.DEBUG
                        || level == ConsoleMessage.MessageLevel.TIP) {
                    Log.d(TAG, msg);
                } else {
                    Log.i(TAG, msg);
                }
                return true;
            }
        });

        wv.setWebViewClient(new WebViewClient() {
            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return false;
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                if (destroyed) {
                    return;
                }
                if (url != null && !url.startsWith("about:") && !url.startsWith("data:")) {
                    Log.i(TAG, "Page started: " + url);
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (destroyed) {
                    return;
                }
                if (!showingErrorPage && url != null
                        && !url.startsWith("about:")
                        && !url.startsWith("data:")) {
                    mainHandler.removeCallbacks(retryRunnable);
                    retryCount = 0;
                    Log.i(TAG, "Page loaded cleanly: " + url);
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (destroyed || request == null || !request.isForMainFrame()) {
                    return;
                }
                Uri uri = request.getUrl();
                if (uri != null && ("about".equals(uri.getScheme()) || "data".equals(uri.getScheme()))) {
                    return;
                }
                int code = error != null ? error.getErrorCode() : -1;
                CharSequence desc = error != null ? error.getDescription() : "Network error";
                String reason = desc + " (" + code + ")";
                Log.w(TAG, "Main frame load error for " + uri + ": " + reason);
                handleLoadFailure(reason);
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
                if (destroyed || request == null || !request.isForMainFrame() || errorResponse == null) {
                    return;
                }
                int status = errorResponse.getStatusCode();
                if (status >= 500) {
                    String reason = "HTTP " + status;
                    Log.w(TAG, "Main frame HTTP server error for " + request.getUrl() + ": " + reason);
                    handleLoadFailure(reason);
                }
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                if (handler != null) {
                    handler.cancel();
                }
                if (destroyed) {
                    return;
                }
                String reason = "TLS certificate verification failed";
                Log.e(TAG, "SSL error for " + (error != null ? error.getUrl() : targetUrl) + ": " + error);
                handleLoadFailure(reason);
            }
        });

        this.webView = wv;
        this.rootLayout.addView(wv);
    }

    public FrameLayout getRootView() {
        return rootLayout;
    }

    public void loadUrl(String url) {
        if (destroyed || webView == null) {
            return;
        }
        String resolved = (url == null || url.trim().isEmpty()) ? DEFAULT_URL : url.trim();
        this.targetUrl = resolved;
        this.showingErrorPage = false;
        this.retryCount = 0;
        mainHandler.removeCallbacks(retryRunnable);
        Log.i(TAG, "Loading URL: " + resolved);
        webView.loadUrl(resolved);
    }

    /**
     * Maps Fire TV D-pad and numeric keys to WebView JavaScript calls via
     * {@code window.__aetherKey(keyName)}. Consumes both ACTION_DOWN and ACTION_UP
     * for handled keys so the WebView does not emit duplicate native focus events.
     */
    public boolean handleKeyEvent(KeyEvent event) {
        if (destroyed || event == null) {
            return false;
        }
        String keyName = mapKeyCode(event.getKeyCode());
        if (keyName == null) {
            return false;
        }
        if (event.getAction() == KeyEvent.ACTION_DOWN) {
            dispatchKeyToWebView(keyName);
        }
        return true;
    }

    public static String mapKeyCode(int keyCode) {
        switch (keyCode) {
            case KeyEvent.KEYCODE_DPAD_LEFT:
                return "ArrowLeft";
            case KeyEvent.KEYCODE_DPAD_RIGHT:
                return "ArrowRight";
            case KeyEvent.KEYCODE_DPAD_UP:
                return "ArrowUp";
            case KeyEvent.KEYCODE_DPAD_DOWN:
                return "ArrowDown";
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
                return "Enter";
            case KeyEvent.KEYCODE_1:
                return "1";
            case KeyEvent.KEYCODE_2:
                return "2";
            case KeyEvent.KEYCODE_3:
                return "3";
            case KeyEvent.KEYCODE_4:
                return "4";
            case KeyEvent.KEYCODE_5:
                return "5";
            default:
                return null;
        }
    }

    public void dispatchKeyToWebView(String keyName) {
        if (destroyed || webView == null || keyName == null) {
            return;
        }
        Log.d(TAG, "Dispatching key to WebView: " + keyName);
        String js = "if (typeof window.__aetherKey === 'function') {"
                + " window.__aetherKey('" + keyName + "');"
                + " } else {"
                + " window.dispatchEvent(new KeyboardEvent('keydown', { key: '" + keyName + "', bubbles: true }));"
                + " }";
        webView.evaluateJavascript(js, null);
    }

    public void onResume() {
        if (!destroyed && webView != null) {
            webView.onResume();
        }
    }

    public void onPause() {
        if (!destroyed && webView != null) {
            webView.onPause();
        }
    }

    /**
     * Cleanly cancels pending retries, detaches, and destroys the WebView to
     * guarantee zero memory leaks on 1.7GB Fire TV hardware.
     */
    public void destroy() {
        if (destroyed) {
            return;
        }
        destroyed = true;
        mainHandler.removeCallbacksAndMessages(null);

        WebView wv = this.webView;
        this.webView = null;
        if (wv != null) {
            try {
                wv.stopLoading();
                wv.setWebChromeClient(null);
                wv.setWebViewClient(new WebViewClient());
                wv.loadUrl("about:blank");
                wv.onPause();
                wv.clearHistory();
                ViewParent parent = wv.getParent();
                if (parent instanceof ViewGroup) {
                    ((ViewGroup) parent).removeView(wv);
                }
                wv.removeAllViews();
                wv.destroy();
            } catch (Throwable t) {
                Log.w(TAG, "Error during WebView teardown", t);
            }
        }
        Log.i(TAG, "WebView helper destroyed cleanly");
    }

    private void handleLoadFailure(String reason) {
        if (destroyed || webView == null) {
            return;
        }
        showingErrorPage = true;
        retryCount++;
        mainHandler.removeCallbacks(retryRunnable);

        String html = buildConnectingHtml(reason, retryCount);
        webView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
        mainHandler.postDelayed(retryRunnable, RETRY_DELAY_MS);
    }

    private String buildConnectingHtml(String reason, int attempt) {
        String safeReason = escapeHtml(reason != null ? reason : "Waiting for network");
        String safeHost = escapeHtml(extractDisplayHost(targetUrl));
        return "<!DOCTYPE html>"
                + "<html><head><meta charset=\"utf-8\">"
                + "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                + "<style>"
                + "html,body{margin:0;padding:0;width:100%;height:100%;background:#020409;color:#e6f4ff;"
                + "font-family:sans-serif;overflow:hidden;display:flex;align-items:center;justify-content:center;}"
                + ".wrap{text-align:center;max-width:720px;padding:32px;}"
                + ".ring{width:64px;height:64px;margin:0 auto 28px;border-radius:50%;"
                + "border:2px solid rgba(72,216,255,0.22);border-top-color:#48d8ff;"
                + "box-shadow:0 0 28px rgba(72,216,255,0.28);animation:spin 1.8s linear infinite;}"
                + "h1{margin:0 0 12px;font-size:26px;font-weight:300;letter-spacing:0.18em;text-transform:uppercase;color:#f0f8ff;}"
                + ".sub{margin:0 0 18px;font-size:15px;letter-spacing:0.06em;color:#7ec8e3;}"
                + ".meta{font-size:12px;letter-spacing:0.04em;color:rgba(160,204,228,0.58);}"
                + "@keyframes spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}"
                + "</style></head><body>"
                + "<div class=\"wrap\">"
                + "<div class=\"ring\"></div>"
                + "<h1>Connecting to Aether Observatory&hellip;</h1>"
                + "<p class=\"sub\">Retrying automatically every 5 seconds (attempt " + attempt + ")</p>"
                + "<p class=\"meta\">" + safeHost + " &middot; " + safeReason + "</p>"
                + "</div></body></html>";
    }

    private static String extractDisplayHost(String url) {
        if (url == null) {
            return "";
        }
        try {
            Uri uri = Uri.parse(url);
            String host = uri.getHost();
            return (host != null && !host.isEmpty()) ? host : url;
        } catch (Exception e) {
            return url;
        }
    }

    private static String escapeHtml(String input) {
        if (input == null) {
            return "";
        }
        return input
                .replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;")
                .replace("'", "&#39;");
    }

    public static String getConfiguredUrl(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String saved = prefs.getString(PREF_KEY_URL, DEFAULT_URL);
        if (saved == null || saved.trim().isEmpty()) {
            return DEFAULT_URL;
        }
        return saved.trim();
    }

    public static void saveConfiguredUrl(Context context, String url) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        if (url == null || url.trim().isEmpty()) {
            prefs.edit().remove(PREF_KEY_URL).apply();
            Log.i(TAG, "Cleared saved URL override; reverting to default URL");
        } else {
            String trimmed = url.trim();
            prefs.edit().putString(PREF_KEY_URL, trimmed).apply();
            Log.i(TAG, "Saved URL override to SharedPreferences: " + trimmed);
        }
    }

    @SuppressWarnings("deprecation")
    public static void applyImmersiveFullscreen(Window window) {
        if (window == null) {
            return;
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
        View decor = window.getDecorView();
        if (decor != null) {
            decor.setBackgroundColor(BG_OBSIDIAN);
            decor.setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
            );
        }
    }
}
