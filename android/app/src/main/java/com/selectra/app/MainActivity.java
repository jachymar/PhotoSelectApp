package com.selectra.app;

import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.Window;
import android.webkit.WebSettings;

import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @SuppressWarnings("deprecation")
    private static void applyLegacySystemBarColors(Window window, int color) {
        if (Build.VERSION.SDK_INT < 35) {
            window.setStatusBarColor(color);
            window.setNavigationBarColor(color);
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(SelectraNativePlugin.class);
        super.onCreate(savedInstanceState);

        if (getBridge() != null && getBridge().getWebView() != null) {
            WebSettings webSettings = getBridge().getWebView().getSettings();
            webSettings.setSupportZoom(false);
            webSettings.setBuiltInZoomControls(false);
            webSettings.setDisplayZoomControls(false);
        }

        Window window = getWindow();
        if (window != null) {
            int bg = Color.parseColor("#09090B");
            applyLegacySystemBarColors(window, bg);
            WindowInsetsControllerCompat controller =
                new WindowInsetsControllerCompat(window, window.getDecorView());
            controller.setAppearanceLightStatusBars(false);
            controller.setAppearanceLightNavigationBars(false);
        }

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (getBridge() != null) {
                    getBridge().triggerWindowJSEvent("selectraHardwareBack");
                }
            }
        });

        handleIncomingIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent);
    }

    private void handleIncomingIntent(Intent intent) {
        if (intent == null) return;
        String openTab = intent.getStringExtra(SelectraBackgroundService.EXTRA_OPEN_TAB);
        if (SelectraBackgroundService.TAB_MENU_PROCESSES.equals(openTab)) {
            SelectraNativePlugin.pendingOpenTab = openTab;
            if (getBridge() != null) {
                getBridge().triggerWindowJSEvent("selectraOpenProcesses");
            }
            return;
        }

        String action = intent.getAction();
        if (Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            boolean accepted = SelectraNativePlugin.handleIncomingShareIntent(this, intent, getBridge());
            if (accepted) {
                intent.setAction(null);
            }
        }
    }
}
