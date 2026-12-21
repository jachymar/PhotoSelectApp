#!/usr/bin/env node
/**
 * ============================================================================
 * SELECTRA — ANDROID APK ONLY PROJECT
 * ============================================================================
 * This repository is EXCLUSIVELY for the native Android APK (`com.selectra.app`)
 * built via Capacitor + GitHub Actions (`.github/workflows/build-android-apk.yml`)
 * and distributed via GitHub Releases. There is a separate project for the web app.
 *
 * Canonical native plugin source:
 *   android/app/src/main/java/com/selectra/app/SelectraNativePlugin.java
 *
 * IMPORTANT: This script NEVER overwrites `SelectraNativePlugin.java`.
 * Instead, it verifies the plugin source is intact and idempotently configures:
 *  - MainActivity.java (registers SelectraNativePlugin BEFORE super.onCreate + dark system bars)
 *  - app/build.gradle (versionName/versionCode, signingConfigs, dependencies)
 *  - AndroidManifest.xml (largeHeap, requestLegacyExternalStorage, MANAGE_EXTERNAL_STORAGE,
 *    READ/WRITE_EXTERNAL_STORAGE, VIBRATE, REQUEST_INSTALL_PACKAGES)
 *  - Dark theme colors (#09090B) & Selectra app icons
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const ANDROID_DIR = path.join(ROOT, 'android');

if (!fs.existsSync(ANDROID_DIR)) {
  console.error('Chybí složka android/. Nejprve spusťte: npx cap add android');
  process.exit(1);
}

const JAVA_PKG_DIR = path.join(
  ANDROID_DIR,
  'app',
  'src',
  'main',
  'java',
  'com',
  'selectra',
  'app'
);
fs.mkdirSync(JAVA_PKG_DIR, { recursive: true });

// 1. Verify canonical SelectraNativePlugin.java (NEVER overwrite it!)
const pluginJavaPath = path.join(JAVA_PKG_DIR, 'SelectraNativePlugin.java');
if (!fs.existsSync(pluginJavaPath)) {
  console.error(
    `Chybí kanonický zdrojový soubor nativního pluginu: ${pluginJavaPath}`
  );
  process.exit(1);
}

const pluginSrc = fs.readFileSync(pluginJavaPath, 'utf8');
const requiredMethods = [
  'getStoragePermissionStatus',
  'requestAllFilesAccess',
  'listStorageRoots',
  'attachSafRoot',
  'removeSafRoot',
  'listLocalDirectory',
  'openLocalDirectory',
  'listGalleryAlbums',
  'listGalleryPhotos',
  'openGalleryAllPhotos',
  'enqueueBackgroundJob',
  'getBackgroundJobs',
  'cancelBackgroundJob',
  'retryBackgroundJob',
  'clearCompletedBackgroundJobs',
  'ensureNotificationPermission',
  'consumePendingSharedSession',
];
const missingMethods = requiredMethods.filter(
  (name) => !pluginSrc.includes(`public void ${name}(`)
);
if (missingMethods.length > 0) {
  console.error(
    `SelectraNativePlugin.java postrádá povinné nativní metody: ${missingMethods.join(', ')}`
  );
  process.exit(1);
}

const bgServiceJavaPath = path.join(JAVA_PKG_DIR, 'SelectraBackgroundService.java');
if (!fs.existsSync(bgServiceJavaPath)) {
  console.error(
    `Chybí nativní služba na pozadí: ${bgServiceJavaPath}`
  );
  process.exit(1);
}

// 2. Write MainActivity.java (MUST register SelectraNativePlugin BEFORE super.onCreate!)
const cleanMainActivityJava = `package com.selectra.app;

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
`;

fs.writeFileSync(
  path.join(JAVA_PKG_DIR, 'MainActivity.java'),
  cleanMainActivityJava,
  'utf8'
);

// 3. Patch android/app/build.gradle
const appGradlePath = path.join(ANDROID_DIR, 'app', 'build.gradle');
if (fs.existsSync(appGradlePath)) {
  let gradle = fs.readFileSync(appGradlePath, 'utf8');

  const targetVersionName = (
    process.env.ANDROID_VERSION_NAME || '2.16.0'
  ).replace(/^v/i, '');
  const parsedCode = Number.parseInt(
    process.env.ANDROID_VERSION_CODE || '302',
    10
  );
  const targetVersionCode =
    Number.isFinite(parsedCode) && parsedCode > 0 ? parsedCode : 302;

  gradle = gradle.replace(
    /versionName\s+"[^"]*"/,
    `versionName "${targetVersionName}"`
  );
  gradle = gradle.replace(
    /versionCode\s+\d+/,
    `versionCode ${targetVersionCode}`
  );

  if (!gradle.includes('ANDROID_KEYSTORE_PATH')) {
    gradle = gradle.replace(
      /buildTypes\s*\{\s*release\s*\{/,
      `signingConfigs {
        release {
            def ksPath = System.getenv("ANDROID_KEYSTORE_PATH")
            if (ksPath != null && !ksPath.isEmpty() && file(ksPath).exists()) {
                storeFile file(ksPath)
                storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias System.getenv("ANDROID_KEY_ALIAS")
                keyPassword System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }
    buildTypes {
        release {
            def ksPath = System.getenv("ANDROID_KEYSTORE_PATH")
            if (ksPath != null && !ksPath.isEmpty() && file(ksPath).exists()) {
                signingConfig signingConfigs.release
            } else {
                signingConfig signingConfigs.debug
            }`
    );
  }

  if (!gradle.includes('play-services-auth')) {
    gradle = gradle.replace(
      /dependencies\s*\{/,
      `dependencies {
    implementation "androidx.documentfile:documentfile:1.0.1"
    implementation "androidx.exifinterface:exifinterface:1.3.7"
    implementation "com.google.android.gms:play-services-auth:21.2.0"`
    );
  }

  gradle = gradle.replace(/\baaptOptions\s*\{/, 'androidResources {');
  gradle = gradle.replace(
    /getDefaultProguardFile\('proguard-android\.txt'\)/g,
    "getDefaultProguardFile('proguard-android-optimize.txt')"
  );
  gradle = gradle.replace(
    /\n*repositories\s*\{\s*flatDir\s*\{[^}]*\}\s*\}\s*\n*/g,
    '\n\n'
  );

  fs.writeFileSync(appGradlePath, gradle, 'utf8');
}

const cordovaPluginsGradlePath = path.join(
  ANDROID_DIR,
  'capacitor-cordova-android-plugins',
  'build.gradle'
);
if (fs.existsSync(cordovaPluginsGradlePath)) {
  let cordovaGradle = fs.readFileSync(cordovaPluginsGradlePath, 'utf8');
  cordovaGradle = cordovaGradle.replace(/\blintOptions\s*\{/, 'lint {');
  cordovaGradle = cordovaGradle.replace(
    /\n\s*flatDir\s*\{[^}]*\}/g,
    ''
  );
  fs.writeFileSync(cordovaPluginsGradlePath, cordovaGradle, 'utf8');
}

// 4. Patch AndroidManifest.xml (All-Files Access, legacy storage, VIBRATE, APK installer, largeHeap)
const manifestPath = path.join(
  ANDROID_DIR,
  'app',
  'src',
  'main',
  'AndroidManifest.xml'
);
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');

  if (!manifest.includes('xmlns:tools=')) {
    manifest = manifest.replace(
      '<manifest xmlns:android="http://schemas.android.com/apk/res/android"',
      '<manifest xmlns:android="http://schemas.android.com/apk/res/android"\n    xmlns:tools="http://schemas.android.com/tools"'
    );
  }
  if (!manifest.includes('android:largeHeap=')) {
    manifest = manifest.replace(
      '<application',
      '<application\n        android:largeHeap="true"'
    );
  }
  if (!manifest.includes('android:requestLegacyExternalStorage=')) {
    manifest = manifest.replace(
      '<application',
      '<application\n        android:requestLegacyExternalStorage="true"'
    );
  }
  if (manifest.includes('android:allowBackup="true"')) {
    manifest = manifest.replace(
      'android:allowBackup="true"',
      'android:allowBackup="false"'
    );
  } else if (!manifest.includes('android:allowBackup=')) {
    manifest = manifest.replace(
      '<application',
      '<application\n        android:allowBackup="false"'
    );
  }
  if (manifest.includes('android:usesCleartextTraffic="true"')) {
    manifest = manifest.replace(
      'android:usesCleartextTraffic="true"',
      'android:usesCleartextTraffic="false"'
    );
  } else if (!manifest.includes('android:usesCleartextTraffic=')) {
    manifest = manifest.replace(
      '<application',
      '<application\n        android:usesCleartextTraffic="false"'
    );
  }
  if (!manifest.includes('android.intent.action.SEND_MULTIPLE')) {
    manifest = manifest.replace(
      '            </intent-filter>\n\n        </activity>',
      `            </intent-filter>

            <intent-filter>
                <action android:name="android.intent.action.SEND" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="image/*" />
            </intent-filter>

            <intent-filter>
                <action android:name="android.intent.action.SEND_MULTIPLE" />
                <category android:name="android.intent.category.DEFAULT" />
                <data android:mimeType="image/*" />
            </intent-filter>

        </activity>`
    );
  }
  if (!manifest.includes('SelectraBackgroundService')) {
    manifest = manifest.replace(
      '</application>',
      `        <service
            android:name=".SelectraBackgroundService"
            android:exported="false"
            android:foregroundServiceType="dataSync" />
    </application>`
    );
  }
  const extraPermissions = [
    'android.permission.ACCESS_NETWORK_STATE',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.WAKE_LOCK',
  ];
  for (const perm of extraPermissions) {
    if (!manifest.includes(perm)) {
      manifest = manifest.replace(
        '</manifest>',
        `    <uses-permission android:name="${perm}" />\n</manifest>`
      );
    }
  }
  if (!manifest.includes('android.permission.VIBRATE')) {
    manifest = manifest.replace(
      '</manifest>',
      '    <uses-permission android:name="android.permission.VIBRATE" />\n</manifest>'
    );
  }
  if (!manifest.includes('android.permission.REQUEST_INSTALL_PACKAGES')) {
    manifest = manifest.replace(
      '</manifest>',
      '    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />\n</manifest>'
    );
  }
  if (!manifest.includes('android.permission.MANAGE_EXTERNAL_STORAGE')) {
    manifest = manifest.replace(
      '</manifest>',
      '    <uses-permission\n        android:name="android.permission.MANAGE_EXTERNAL_STORAGE"\n        tools:ignore="ScopedStorage" />\n</manifest>'
    );
  }
  if (!manifest.includes('android.permission.READ_EXTERNAL_STORAGE')) {
    manifest = manifest.replace(
      '</manifest>',
      '    <uses-permission\n        android:name="android.permission.READ_EXTERNAL_STORAGE"\n        android:maxSdkVersion="32" />\n</manifest>'
    );
  }
  if (!manifest.includes('android.permission.WRITE_EXTERNAL_STORAGE')) {
    manifest = manifest.replace(
      '</manifest>',
      '    <uses-permission\n        android:name="android.permission.WRITE_EXTERNAL_STORAGE"\n        android:maxSdkVersion="29" />\n</manifest>'
    );
  }
  if (!manifest.includes('<queries>')) {
    manifest = manifest.replace(
      '</manifest>',
      `    <queries>
        <intent>
            <action android:name="android.intent.action.EDIT" />
            <data android:mimeType="image/*" />
        </intent>
        <intent>
            <action android:name="android.intent.action.SEND" />
            <data android:mimeType="image/*" />
        </intent>
        <intent>
            <action android:name="android.intent.action.SEND" />
            <data android:mimeType="*/*" />
        </intent>
        <intent>
            <action android:name="android.intent.action.VIEW" />
            <data android:mimeType="image/*" />
        </intent>
    </queries>
</manifest>`
    );
  }

  fs.writeFileSync(manifestPath, manifest, 'utf8');
}

// 5. Update colors.xml, ic_launcher_background.xml, and styles.xml to match Selectra darkroom theme (#09090B)
const valuesDir = path.join(ANDROID_DIR, 'app', 'src', 'main', 'res', 'values');
fs.mkdirSync(valuesDir, { recursive: true });
fs.writeFileSync(
  path.join(valuesDir, 'colors.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="colorPrimary">#09090B</color>
    <color name="colorPrimaryDark">#09090B</color>
    <color name="colorAccent">#F59E0B</color>
</resources>
`,
  'utf8'
);

fs.writeFileSync(
  path.join(valuesDir, 'ic_launcher_background.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#09090B</color>
</resources>
`,
  'utf8'
);

const stylesPath = path.join(valuesDir, 'styles.xml');
if (fs.existsSync(stylesPath)) {
  let styles = fs.readFileSync(stylesPath, 'utf8');
  if (!styles.includes('android:windowBackground')) {
    styles = styles.replace(
      '<item name="android:background">@null</item>',
      `<item name="android:background">@null</item>
        <item name="android:windowBackground">@color/colorPrimary</item>
        <item name="android:statusBarColor">@color/colorPrimaryDark</item>
        <item name="android:navigationBarColor">@color/colorPrimaryDark</item>`
    );
    fs.writeFileSync(stylesPath, styles, 'utf8');
  }
}

// 5b. Write monochrome white + transparent notification status-bar icon (Samsung One UI & Android)
const drawableDir = path.join(ANDROID_DIR, 'app', 'src', 'main', 'res', 'drawable');
fs.mkdirSync(drawableDir, { recursive: true });
fs.writeFileSync(
  path.join(drawableDir, 'ic_stat_selectra.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:fillColor="#00000000"
        android:pathData="M3.2,8.4 L3.2,5.4 C3.2,4.18 4.18,3.2 5.4,3.2 L8.4,3.2"
        android:strokeWidth="2.1"
        android:strokeColor="#FFFFFF"
        android:strokeLineCap="round"
        android:strokeLineJoin="round" />
    <path
        android:fillColor="#00000000"
        android:pathData="M15.6,3.2 L18.6,3.2 C19.82,3.2 20.8,4.18 20.8,5.4 L20.8,8.4"
        android:strokeWidth="2.1"
        android:strokeColor="#FFFFFF"
        android:strokeLineCap="round"
        android:strokeLineJoin="round" />
    <path
        android:fillColor="#00000000"
        android:pathData="M20.8,15.6 L20.8,18.6 C20.8,19.82 19.82,20.8 18.6,20.8 L15.6,20.8"
        android:strokeWidth="2.1"
        android:strokeColor="#FFFFFF"
        android:strokeLineCap="round"
        android:strokeLineJoin="round" />
    <path
        android:fillColor="#00000000"
        android:pathData="M8.4,20.8 L5.4,20.8 C4.18,20.8 3.2,19.82 3.2,18.6 L3.2,15.6"
        android:strokeWidth="2.1"
        android:strokeColor="#FFFFFF"
        android:strokeLineCap="round"
        android:strokeLineJoin="round" />
    <path
        android:fillColor="#00000000"
        android:pathData="M12,7.8 A4.2,4.2 0 1,0 12,16.2 A4.2,4.2 0 1,0 12,7.8 Z"
        android:strokeWidth="1.9"
        android:strokeColor="#FFFFFF" />
    <path
        android:fillColor="#FFFFFF"
        android:pathData="M12,10.2 A1.8,1.8 0 1,0 12,13.8 A1.8,1.8 0 1,0 12,10.2 Z" />
</vector>
`,
  'utf8'
);

// 6. Copy Selectra icons into mipmap launcher slots (transparent adaptive foreground + dark launcher base)
const srcIcon512 = path.join(ROOT, 'public', 'pwa-512x512.png');
const srcIcon192 = path.join(ROOT, 'public', 'pwa-192x192.png');
const srcAdaptiveFg = path.join(__dirname, 'android-foreground-512x512.png');
const srcMaskable = path.join(ROOT, 'public', 'pwa-maskable-512x512.png');

if (fs.existsSync(srcIcon512)) {
  const resDir = path.join(ANDROID_DIR, 'app', 'src', 'main', 'res');
  const mipmapDirs = [
    'mipmap-mdpi',
    'mipmap-hdpi',
    'mipmap-xhdpi',
    'mipmap-xxhdpi',
    'mipmap-xxxhdpi',
  ];
  for (const dirName of mipmapDirs) {
    const targetDir = path.join(resDir, dirName);
    if (!fs.existsSync(targetDir)) continue;
    const baseIcon =
      dirName === 'mipmap-mdpi' || dirName === 'mipmap-hdpi'
        ? fs.existsSync(srcIcon192)
          ? srcIcon192
          : srcIcon512
        : srcIcon512;
    const fgIcon = fs.existsSync(srcAdaptiveFg)
      ? srcAdaptiveFg
      : fs.existsSync(srcMaskable)
        ? srcMaskable
        : srcIcon512;

    for (const fileName of ['ic_launcher.png', 'ic_launcher_round.png']) {
      const p = path.join(targetDir, fileName);
      if (fs.existsSync(p)) fs.copyFileSync(baseIcon, p);
    }
    const fgPath = path.join(targetDir, 'ic_launcher_foreground.png');
    if (fs.existsSync(fgPath)) fs.copyFileSync(fgIcon, fgPath);
  }
}

console.log(
  'Android APK projekt (SelectraNativePlugin ověřen + MainActivity + manifest + ikony) je připraven.'
);
