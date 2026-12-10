package com.carlos.aetherdream;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

/**
 * Lightweight boot receiver logging Aether Observatory readiness on Fire TV startup.
 */
public class BootReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = (intent != null) ? intent.getAction() : "unknown";
        String url = (context != null) ? AetherWebViewHelper.getConfiguredUrl(context) : AetherWebViewHelper.DEFAULT_URL;
        Log.i(AetherWebViewHelper.TAG, "BootReceiver ready (" + action + "), configured URL: " + url);
    }
}
