package com.carlos.aetherdream;

import android.service.dreams.DreamService;
import android.util.Log;
import android.view.KeyEvent;

/**
 * Native Amazon Fire TV / Android Daydream screensaver hosting the
 * Aether Observatory WebGL/WebView experience.
 */
public class AetherDreamService extends DreamService {

    private AetherWebViewHelper webViewHelper;

    @Override
    public void onAttachedToWindow() {
        super.onAttachedToWindow();
        Log.i(AetherWebViewHelper.TAG, "AetherDreamService onAttachedToWindow");

        setInteractive(true);
        setFullscreen(true);
        setScreenBright(true);
        AetherWebViewHelper.applyImmersiveFullscreen(getWindow());

        webViewHelper = new AetherWebViewHelper(this);
        setContentView(webViewHelper.getRootView());

        String url = AetherWebViewHelper.getConfiguredUrl(this);
        webViewHelper.loadUrl(url);
    }

    @Override
    public void onDreamingStarted() {
        super.onDreamingStarted();
        Log.i(AetherWebViewHelper.TAG, "AetherDreamService onDreamingStarted");
        AetherWebViewHelper.applyImmersiveFullscreen(getWindow());
        if (webViewHelper != null) {
            webViewHelper.onResume();
        }
    }

    @Override
    public void onDreamingStopped() {
        Log.i(AetherWebViewHelper.TAG, "AetherDreamService onDreamingStopped");
        if (webViewHelper != null) {
            webViewHelper.onPause();
        }
        super.onDreamingStopped();
    }

    @Override
    public void onDetachedFromWindow() {
        Log.i(AetherWebViewHelper.TAG, "AetherDreamService onDetachedFromWindow");
        if (webViewHelper != null) {
            webViewHelper.destroy();
            webViewHelper = null;
        }
        super.onDetachedFromWindow();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event != null) {
            int keyCode = event.getKeyCode();
            if (keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_ESCAPE) {
                if (event.getAction() == KeyEvent.ACTION_DOWN) {
                    Log.i(AetherWebViewHelper.TAG, "Exiting dream on BACK/ESCAPE");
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
}
