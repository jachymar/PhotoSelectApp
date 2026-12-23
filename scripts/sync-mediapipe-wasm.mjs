#!/usr/bin/env node
/**
 * Copies the ES-module MediaPipe Vision WASM runtime into public/mediapipe/wasm/
 * so @mediapipe/tasks-vision runs 100% locally inside the Android APK WebView.
 *
 * Only `vision_wasm_module_internal.{js,wasm}` are copied (~3.65 MB gzipped in APK),
 * skipping unused mask_tracker and non-module duplicate WASM binaries.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const DEST_DIR = path.join(ROOT, 'public', 'mediapipe', 'wasm');

const FILES = [
  'vision_wasm_module_internal.js',
  'vision_wasm_module_internal.wasm',
];

if (!fs.existsSync(SRC_DIR)) {
  console.error(
    `[sync-mediapipe-wasm] Missing source directory: ${SRC_DIR}\nRun npm install first.`
  );
  process.exit(1);
}

fs.mkdirSync(DEST_DIR, { recursive: true });

// Remove any stale files from previous versions so APK stays lean
for (const existing of fs.readdirSync(DEST_DIR)) {
  if (!FILES.includes(existing)) {
    fs.rmSync(path.join(DEST_DIR, existing), { force: true });
  }
}

let copiedCount = 0;
for (const file of FILES) {
  const srcPath = path.join(SRC_DIR, file);
  const destPath = path.join(DEST_DIR, file);
  if (!fs.existsSync(srcPath)) {
    console.error(`[sync-mediapipe-wasm] Missing required file: ${srcPath}`);
    process.exit(1);
  }
  const srcStat = fs.statSync(srcPath);
  const destStat = fs.existsSync(destPath) ? fs.statSync(destPath) : null;
  if (
    destStat &&
    destStat.size === srcStat.size &&
    destStat.mtimeMs >= srcStat.mtimeMs
  ) {
    continue;
  }
  fs.copyFileSync(srcPath, destPath);
  copiedCount++;
}

if (copiedCount > 0) {
  console.log(`[sync-mediapipe-wasm] Synced ${copiedCount} file(s) to public/mediapipe/wasm/`);
}
