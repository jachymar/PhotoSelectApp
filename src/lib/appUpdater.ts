import { APP_BUILD_NUMBER, APP_VERSION } from './version';
import { getCurrentLanguage, getIntlLocale, tr, type AppLanguage } from './i18n';
import type {
  NativeApkDownloadProgress,
  NativeApkInstallResult,
  NativeAppBuildInfo,
} from './localMedia';

const DEFAULT_UPDATE_REPO = 'jachymar/PhotoSelectApp';

interface GitHubReleaseAsset {
  id: number;
  name: string;
  size: number;
  content_type?: string;
  browser_download_url: string;
  url: string;
}

interface GitHubReleasePayload {
  tag_name: string;
  name?: string;
  body?: string;
  html_url: string;
  published_at?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubReleaseAsset[];
}

export interface InstalledVersionInfo {
  versionTag: string;
  versionCode: number | null;
  buildNumber: string | null;
  isNativeAndroid: boolean;
  hasPendingApk: boolean;
  sha1Fingerprint: string | null;
}

export interface ReleaseUpdateInfo {
  tagName: string;
  releaseTitle: string;
  publishedAt: string | null;
  releaseNotes: string;
  htmlUrl: string;
  apkName: string;
  apkSizeBytes: number;
  browserDownloadUrl: string;
  apiAssetUrl: string;
  remoteVersionCode: number | null;
}

export type UpdateCheckResult =
  | {
      status: 'update_available';
      installed: InstalledVersionInfo;
      release: ReleaseUpdateInfo;
    }
  | {
      status: 'up_to_date';
      installed: InstalledVersionInfo;
      latestTag: string;
    }
  | {
      status: 'no_release';
      installed: InstalledVersionInfo;
    }
  | {
      status: 'error';
      installed: InstalledVersionInfo;
      message: string;
    };

function normalizeUpdateRepoSlug(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  const withoutProtocol = trimmed
    .replace(/^https?:\/\/(www\.)?github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
  const parts = withoutProtocol.split('/').filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]}/${parts[1]}`;
  }
  return '';
}

function getUpdateSourceRepo(): string {
  const envRaw = (
    import.meta as unknown as { env?: Record<string, string | undefined> }
  ).env?.VITE_GITHUB_REPO;
  const normalizedEnv = envRaw ? normalizeUpdateRepoSlug(envRaw) : '';
  return normalizedEnv || DEFAULT_UPDATE_REPO;
}

function parseVersionSegments(versionStr: string): number[] {
  const cleaned = versionStr.trim().replace(/^v/i, '').split(/[-+]/)[0];
  return cleaned
    .split('.')
    .map((part) => {
      const n = Number.parseInt(part, 10);
      return Number.isFinite(n) ? n : 0;
    });
}

export function compareVersionTags(a: string, b: string): number {
  const segA = parseVersionSegments(a);
  const segB = parseVersionSegments(b);
  const len = Math.max(segA.length, segB.length);
  for (let i = 0; i < len; i++) {
    const va = segA[i] ?? 0;
    const vb = segB[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

function extractRemoteVersionCode(body?: string): number | null {
  if (!body) return null;
  const match = body.match(/versionCode[:\s`]*(\d+)/i);
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export async function getInstalledVersionInfo(): Promise<InstalledVersionInfo> {
  const nativeFn =
    typeof window !== 'undefined'
      ? window.FrameCullNative?.getAppBuildInfo
      : undefined;

  let nativeInfo: NativeAppBuildInfo | null = null;
  if (nativeFn) {
    nativeInfo = await nativeFn();
  }

  if (nativeInfo && nativeInfo.versionName) {
    const normalizedTag = nativeInfo.versionName.startsWith('v')
      ? nativeInfo.versionName
      : `v${nativeInfo.versionName}`;
    return {
      versionTag: normalizedTag,
      versionCode: nativeInfo.versionCode || null,
      buildNumber: APP_BUILD_NUMBER,
      isNativeAndroid: true,
      hasPendingApk: Boolean(nativeInfo.hasPendingApk),
      sha1Fingerprint:
        nativeInfo.sha1Fingerprint && nativeInfo.sha1Fingerprint.trim()
          ? nativeInfo.sha1Fingerprint.trim()
          : null,
    };
  }

  return {
    versionTag: APP_VERSION.startsWith('v') ? APP_VERSION : `v${APP_VERSION}`,
    versionCode: null,
    buildNumber: APP_BUILD_NUMBER,
    isNativeAndroid: Boolean(window?.FrameCullNative?.isAvailable?.()),
    hasPendingApk: false,
    sha1Fingerprint: null,
  };
}

export async function checkForAppUpdate(): Promise<UpdateCheckResult> {
  const installed = await getInstalledVersionInfo();
  const repo = getUpdateSourceRepo();

  try {
    const fetchInit: RequestInit = {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
      },
      cache: 'no-store',
    };
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      fetchInit.signal = AbortSignal.timeout(15_000);
    }

    const response = await fetch(
      `https://api.github.com/repos/${repo}/releases/latest`,
      fetchInit
    );

    if (response.status === 404) {
      return {
        status: 'no_release',
        installed,
      };
    }

    if (response.status === 403 || response.status === 429) {
      return {
        status: 'error',
        installed,
        message: tr(
          'Limit požadavků GitHub API byl dočasně vyčerpán. Zkuste kontrolu aktualizací později.',
          'GitHub API rate limit was temporarily reached. Please check for updates later.'
        ),
      };
    }

    if (!response.ok) {
      return {
        status: 'error',
        installed,
        message: tr(
          `Nepodařilo se ověřit aktualizace (stav ${response.status}). Zkuste to za chvíli znovu.`,
          `Could not check for updates (status ${response.status}). Please try again shortly.`
        ),
      };
    }

    const data = (await response.json()) as GitHubReleasePayload;
    const assets = Array.isArray(data.assets) ? data.assets : [];
    const apkAsset =
      assets.find((a) => a.name.toLowerCase().endsWith('.apk')) ||
      assets.find(
        (a) => a.content_type === 'application/vnd.android.package-archive'
      );

    if (!apkAsset) {
      return {
        status: 'error',
        installed,
        message: tr(
          'Nejnovější vydání zatím neobsahuje instalační balíček Selectra.apk.',
          'The latest release does not include the Selectra.apk installer yet.'
        ),
      };
    }

    const downloadUrl = (apkAsset.browser_download_url || '').trim();
    const isTrustedDownloadUrl =
      downloadUrl.startsWith('https://github.com/') ||
      downloadUrl.startsWith('https://objects.githubusercontent.com/');
    if (!isTrustedDownloadUrl) {
      return {
        status: 'error',
        installed,
        message: tr(
          'Odkaz na aktualizaci nepochází z důvěryhodného zdroje GitHub.',
          'The update download URL does not originate from a trusted GitHub host.'
        ),
      };
    }

    const remoteTag = data.tag_name.startsWith('v')
      ? data.tag_name
      : `v${data.tag_name}`;
    const remoteVersionCode = extractRemoteVersionCode(data.body);

    let isNewer = false;
    if (
      installed.versionCode !== null &&
      remoteVersionCode !== null &&
      remoteVersionCode !== installed.versionCode
    ) {
      isNewer = remoteVersionCode > installed.versionCode;
    } else {
      isNewer = compareVersionTags(remoteTag, installed.versionTag) > 0;
    }

    if (!isNewer) {
      return {
        status: 'up_to_date',
        installed,
        latestTag: remoteTag,
      };
    }

    const cleanedNotes = (data.body || '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/^\s*versionCode[:\s`]*\d+\s*$/gim, '')
      .trim();

    return {
      status: 'update_available',
      installed,
      release: {
        tagName: remoteTag,
        releaseTitle: data.name || `Selectra ${remoteTag}`,
        publishedAt: data.published_at || null,
        releaseNotes: cleanedNotes,
        htmlUrl: data.html_url,
        apkName: apkAsset.name,
        apkSizeBytes: apkAsset.size,
        browserDownloadUrl: downloadUrl,
        apiAssetUrl: apkAsset.url,
        remoteVersionCode,
      },
    };
  } catch {
    return {
      status: 'error',
      installed,
      message: tr(
        'Nepodařilo se zkontrolovat aktualizace. Zkontrolujte připojení k internetu.',
        'Could not check for updates. Check your internet connection.'
      ),
    };
  }
}

export async function startUpdateDownloadAndInstall(
  release: ReleaseUpdateInfo,
  onProgress?: (progress: NativeApkDownloadProgress) => void
): Promise<NativeApkInstallResult | { status: 'opened_browser' }> {
  const nativeDownload = window.FrameCullNative?.downloadAndInstallApk;

  if (nativeDownload) {
    let unsubscribe: (() => void) | null = null;
    if (onProgress && window.FrameCullNative?.onApkDownloadProgress) {
      unsubscribe = await window.FrameCullNative.onApkDownloadProgress(
        onProgress
      );
    }
    try {
      return await nativeDownload({
        apkUrl: release.browserDownloadUrl,
        githubToken: null,
        versionTag: release.tagName,
      });
    } finally {
      if (unsubscribe) {
        unsubscribe();
      }
    }
  }

  await openReleaseUrlExternally(release.browserDownloadUrl || release.htmlUrl);
  return { status: 'opened_browser' };
}

export async function completePendingApkInstall(): Promise<NativeApkInstallResult | null> {
  if (!window.FrameCullNative?.installPendingApk) return null;
  return await window.FrameCullNative.installPendingApk();
}

export async function openReleaseUrlExternally(url: string): Promise<void> {
  if (window.FrameCullNative?.openExternalUrl) {
    await window.FrameCullNative.openExternalUrl(url);
    return;
  }
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export function formatApkSizeMb(
  bytes: number,
  lang: AppLanguage = getCurrentLanguage()
): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  const formatted = lang === 'en' ? mb.toFixed(1) : mb.toFixed(1).replace('.', ',');
  return `${formatted} MB`;
}

export function formatCzechReleaseDate(
  iso?: string | null,
  lang: AppLanguage = getCurrentLanguage()
): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(getIntlLocale(lang), {
    day: 'numeric',
    month: 'numeric',
    year: 'numeric',
  });
}
