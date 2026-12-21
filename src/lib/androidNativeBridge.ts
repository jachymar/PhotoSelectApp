import { Capacitor, registerPlugin } from '@capacitor/core';
import { tr } from './i18n';
import type { PluginListenerHandle } from '@capacitor/core';
import type {
  FrameCullNativeBridge,
  ListGalleryAlbumsResult,
  ListGalleryPhotosResult,
  ListStorageRootsResult,
  LocalDirectoryListing,
  LocalStoragePermissionStatus,
  LocalStorageRoot,
  NativeApkDownloadProgress,
  NativeApkInstallResult,
  NativeAppBuildInfo,
  NativeBackgroundJobRecord,
  NativeBackgroundJobSpec,
  NativeBackgroundJobsEvent,
  NativeBatchOpResult,
  NativeGooglePhotosApiResponse,
  NativeGooglePhotosAuthResult,
  NativeGooglePhotosUploadOptions,
  NativeGooglePhotosUploadResult,
  NativeOpenInEditorOptions,
  NativePersistedFolderInfo,
  NativePhotoEditorApp,
  NativePickResult,
  NativeSharePhotoOptions,
  NativeSharePhotoProgress,
} from './localMedia';

interface SelectraNativePluginContract {
  getStoragePermissionStatus(): Promise<LocalStoragePermissionStatus>;
  requestAllFilesAccess(): Promise<{ granted: boolean }>;
  listStorageRoots(): Promise<ListStorageRootsResult>;
  attachSafRoot(): Promise<{ cancelled?: boolean; root?: LocalStorageRoot }>;
  removeSafRoot(options: { treeId: string }): Promise<void>;
  listLocalDirectory(options: {
    kind: 'file' | 'saf';
    path?: string;
    treeId?: string;
    docId?: string;
  }): Promise<LocalDirectoryListing>;
  openLocalDirectory(options: {
    kind: 'file' | 'saf';
    path?: string;
    treeId?: string;
    docId?: string;
    folderName?: string;
    folderPath?: string;
    recursive?: boolean;
  }): Promise<NativePickResult & { cancelled?: boolean }>;
  listGalleryAlbums(options: {
    forceRefresh?: boolean;
  }): Promise<ListGalleryAlbumsResult>;
  listGalleryPhotos(options: {
    albumPath?: string;
    monthKey?: string;
    offset?: number;
    limit?: number;
    forceRefresh?: boolean;
  }): Promise<ListGalleryPhotosResult>;
  openGalleryAllPhotos(options: {
    anchorPhotoId?: string;
    forceRefresh?: boolean;
  }): Promise<NativePickResult & { cancelled?: boolean }>;
  pickDirectoryTree(): Promise<NativePickResult & { cancelled?: boolean }>;
  listPersistedFolders(): Promise<{ folders: NativePersistedFolderInfo[] }>;
  openPersistedDirectoryTree(options: {
    folderId: string;
  }): Promise<NativePickResult & { cancelled?: boolean }>;
  forgetPersistedFolder(options: { folderId: string }): Promise<void>;
  listSubfolderFileNames(options: {
    folderId: string;
    subfolderName: string;
  }): Promise<{ names: string[] }>;
  readFileSlice(options: {
    uri: string;
    start: number;
    end: number;
  }): Promise<{ data: string }>;
  getThumbnail(options: {
    uri: string;
  }): Promise<{ dataUrl?: string | null }>;
  extractRawThumbnail(options: {
    uri: string;
  }): Promise<{
    filePath?: string | null;
    orientation?: number;
  }>;
  extractRawPreview(options: {
    uri: string;
  }): Promise<{
    filePath?: string | null;
    orientation?: number;
  }>;
  copyToSubfolder(options: {
    folderId: string;
    subfolderName: string;
    fileUris: string[];
  }): Promise<NativeBatchOpResult>;
  moveToSubfolder(options: {
    folderId: string;
    subfolderName: string;
    fileUris: string[];
  }): Promise<NativeBatchOpResult>;
  deleteFilesPermanently(options: {
    fileUris: string[];
  }): Promise<NativeBatchOpResult>;
  triggerHaptic(options: {
    intensity: 'light' | 'medium' | 'heavy';
    kind: string;
  }): Promise<void>;
  googleSignIn(options: {
    webClientId: string;
    forceAccountSelect?: boolean;
    loginHint?: string | null;
  }): Promise<{
    cancelled?: boolean;
    idToken?: string;
    accessToken?: string;
    email?: string | null;
  }>;
  silentRefreshDriveToken(options: {
    webClientId: string;
    invalidateToken?: string | null;
  }): Promise<{
    available?: boolean;
    idToken?: string;
    accessToken?: string;
    email?: string | null;
  }>;
  googleSignOut(): Promise<void>;
  getAppBuildInfo(): Promise<NativeAppBuildInfo>;
  downloadAndInstallApk(options: {
    apkUrl: string;
    githubToken?: string | null;
    versionTag?: string | null;
  }): Promise<NativeApkInstallResult>;
  installPendingApk(): Promise<NativeApkInstallResult>;
  openExternalUrl(options: { url: string }): Promise<void>;
  sharePhoto(options: NativeSharePhotoOptions): Promise<{
    shared: boolean;
    fileName?: string;
    mimeType?: string;
  }>;
  listPhotoEditorApps(): Promise<{ apps: NativePhotoEditorApp[] }>;
  openPhotoInEditor(options: NativeOpenInEditorOptions): Promise<{
    launched: boolean;
    packageName?: string;
  }>;
  addListener(
    eventName: 'apkDownloadProgress',
    listenerFunc: (progress: NativeApkDownloadProgress) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'sharePhotoProgress',
    listenerFunc: (progress: NativeSharePhotoProgress) => void
  ): Promise<PluginListenerHandle>;
  requestGooglePhotosAuth(options: {
    interactive?: boolean;
    forceAccountSelect?: boolean;
    loginHint?: string | null;
    invalidateToken?: string | null;
  }): Promise<NativeGooglePhotosAuthResult>;
  googlePhotosApiRequest(options: {
    method: 'GET' | 'POST';
    path: string;
    accessToken: string;
    body?: string | null;
  }): Promise<NativeGooglePhotosApiResponse>;
  uploadPhotoToGooglePhotos(
    options: NativeGooglePhotosUploadOptions
  ): Promise<NativeGooglePhotosUploadResult>;
  ensureNotificationPermission(): Promise<{ granted: boolean }>;
  enqueueBackgroundJob(options: {
    job: NativeBackgroundJobSpec;
  }): Promise<{ job: NativeBackgroundJobRecord }>;
  getBackgroundJobs(): Promise<{ jobs: NativeBackgroundJobRecord[] }>;
  cancelBackgroundJob(options: {
    jobId: string;
  }): Promise<{ cancelled: boolean }>;
  retryBackgroundJob(options: {
    jobId: string;
    driveAccessToken?: string | null;
    photosAccessToken?: string | null;
  }): Promise<{ retried: boolean }>;
  clearCompletedBackgroundJobs(): Promise<{
    jobs: NativeBackgroundJobRecord[];
  }>;
  consumePendingOpenTab(): Promise<{ tab?: string | null }>;
  consumePendingSharedSession(): Promise<{
    session?: (NativePickResult & { cancelled?: boolean }) | null;
  }>;
  addListener(
    eventName: 'backgroundJobsUpdated',
    listenerFunc: (event: NativeBackgroundJobsEvent) => void
  ): Promise<PluginListenerHandle>;
}

const SelectraNative =
  registerPlugin<SelectraNativePluginContract>('SelectraNative');

export function isCapacitorNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function initAndroidNativeBridge(): void {
  if (typeof window === 'undefined') return;
  if (!isCapacitorNativeApp()) return;
  if (window.FrameCullNative) return;

  const bridge: FrameCullNativeBridge = {
    isAvailable() {
      return true;
    },

    async getStoragePermissionStatus() {
      return await SelectraNative.getStoragePermissionStatus();
    },

    async requestAllFilesAccess() {
      return await SelectraNative.requestAllFilesAccess();
    },

    async listStorageRoots() {
      const res = await SelectraNative.listStorageRoots();
      return {
        hasAllFilesAccess: Boolean(res?.hasAllFilesAccess),
        roots: Array.isArray(res?.roots) ? res.roots : [],
        shortcuts: Array.isArray(res?.shortcuts) ? res.shortcuts : [],
      };
    },

    async attachSafRoot() {
      const res = await SelectraNative.attachSafRoot();
      if (!res || res.cancelled || !res.root) return null;
      return res.root;
    },

    async removeSafRoot(treeId: string) {
      try {
        await SelectraNative.removeSafRoot({ treeId });
      } catch {
        // Ignore removal errors
      }
    },

    async listLocalDirectory(params) {
      const res = await SelectraNative.listLocalDirectory(params);
      return {
        folderId: res.folderId,
        name: res.name || tr('Lokální složka', 'Local folder'),
        kind: res.kind || params.kind,
        path: res.path,
        parentPath: res.parentPath,
        treeId: res.treeId,
        docId: res.docId,
        canGoUp: Boolean(res.canGoUp),
        subfolders: Array.isArray(res.subfolders) ? res.subfolders : [],
        photos: Array.isArray(res.photos) ? res.photos : [],
      };
    },

    async openLocalDirectory(params) {
      const res = await SelectraNative.openLocalDirectory(params);
      if (!res || res.cancelled || !res.folderId) return null;
      return {
        folderId: res.folderId,
        folderName:
          res.folderName ||
          params.folderName ||
          tr('Lokální složka', 'Local folder'),
        ...(res.folderPath || params.folderPath
          ? { folderPath: res.folderPath || params.folderPath }
          : {}),
        files: Array.isArray(res.files) ? res.files : [],
      };
    },

    async listGalleryAlbums(params) {
      const res = await SelectraNative.listGalleryAlbums({
        forceRefresh: Boolean(params?.forceRefresh),
      });
      return {
        hasAllFilesAccess: Boolean(res?.hasAllFilesAccess),
        totalPhotoCount:
          typeof res?.totalPhotoCount === 'number' ? res.totalPhotoCount : 0,
        albums: Array.isArray(res?.albums) ? res.albums : [],
      };
    },

    async listGalleryPhotos(params) {
      const res = await SelectraNative.listGalleryPhotos({
        ...(params?.albumPath ? { albumPath: params.albumPath } : {}),
        ...(params?.monthKey ? { monthKey: params.monthKey } : {}),
        ...(typeof params?.offset === 'number' ? { offset: params.offset } : {}),
        ...(typeof params?.limit === 'number' ? { limit: params.limit } : {}),
        forceRefresh: Boolean(params?.forceRefresh),
      });
      return {
        hasAllFilesAccess: Boolean(res?.hasAllFilesAccess),
        totalCount: typeof res?.totalCount === 'number' ? res.totalCount : 0,
        filteredCount:
          typeof res?.filteredCount === 'number' ? res.filteredCount : 0,
        offset: typeof res?.offset === 'number' ? res.offset : 0,
        hasMore: Boolean(res?.hasMore),
        nextOffset: typeof res?.nextOffset === 'number' ? res.nextOffset : 0,
        months: Array.isArray(res?.months) ? res.months : [],
        photos: Array.isArray(res?.photos) ? res.photos : [],
      };
    },

    async openGalleryAllPhotos(params) {
      const res = await SelectraNative.openGalleryAllPhotos({
        ...(params?.anchorPhotoId
          ? { anchorPhotoId: params.anchorPhotoId }
          : {}),
        forceRefresh: Boolean(params?.forceRefresh),
      });
      if (!res || res.cancelled || !res.folderId) return null;
      return {
        folderId: res.folderId,
        folderName: res.folderName || tr('Všechny fotky', 'All Photos'),
        ...(res.folderPath ? { folderPath: res.folderPath } : {}),
        isGalleryAll: true,
        sortOrder: res.sortOrder || 'newest-first',
        ...(typeof res.totalInGallery === 'number'
          ? { totalInGallery: res.totalInGallery }
          : {}),
        files: Array.isArray(res.files) ? res.files : [],
      };
    },

    async pickDirectoryTree() {
      const res = await SelectraNative.pickDirectoryTree();
      if (!res || res.cancelled || !res.folderId) return null;
      return {
        folderId: res.folderId,
        folderName: res.folderName || tr('Lokální složka', 'Local folder'),
        ...(res.folderPath ? { folderPath: res.folderPath } : {}),
        files: Array.isArray(res.files) ? res.files : [],
      };
    },

    async listPersistedFolders() {
      try {
        const res = await SelectraNative.listPersistedFolders();
        return Array.isArray(res?.folders) ? res.folders : [];
      } catch {
        return [];
      }
    },

    async openPersistedDirectoryTree(folderId: string) {
      const res = await SelectraNative.openPersistedDirectoryTree({ folderId });
      if (!res || res.cancelled || !res.folderId) return null;
      return {
        folderId: res.folderId,
        folderName: res.folderName || tr('Lokální složka', 'Local folder'),
        ...(res.folderPath ? { folderPath: res.folderPath } : {}),
        ...(res.isSharedSession ? { isSharedSession: true } : {}),
        ...(res.isGalleryAll ? { isGalleryAll: true } : {}),
        ...(res.sortOrder ? { sortOrder: res.sortOrder } : {}),
        ...(typeof res.totalInGallery === 'number'
          ? { totalInGallery: res.totalInGallery }
          : {}),
        ...(res.sourceFolderName ? { sourceFolderName: res.sourceFolderName } : {}),
        ...(typeof res.allResolvedToStorage === 'boolean'
          ? { allResolvedToStorage: res.allResolvedToStorage }
          : {}),
        ...(typeof res.hasStagedCopies === 'boolean'
          ? { hasStagedCopies: res.hasStagedCopies }
          : {}),
        ...(typeof res.sharedCount === 'number'
          ? { sharedCount: res.sharedCount }
          : {}),
        files: Array.isArray(res.files) ? res.files : [],
      };
    },

    async forgetPersistedFolder(folderId: string) {
      try {
        await SelectraNative.forgetPersistedFolder({ folderId });
      } catch {
        // Ignore cleanup errors
      }
    },

    async listSubfolderFileNames(folderId: string, subfolderName: string) {
      try {
        const res = await SelectraNative.listSubfolderFileNames({
          folderId,
          subfolderName,
        });
        return Array.isArray(res?.names) ? res.names : [];
      } catch {
        return [];
      }
    },

    async readFileSlice(uri: string, start: number, end: number) {
      const res = await SelectraNative.readFileSlice({ uri, start, end });
      return res.data;
    },

    async getThumbnailUrl(uri: string) {
      if (!uri) return null;
      try {
        const res = await SelectraNative.getThumbnail({ uri });
        return res?.dataUrl || null;
      } catch {
        return null;
      }
    },

    async getFullMediaUrl(uri: string) {
      if (!uri) return null;
      return Capacitor.convertFileSrc(uri);
    },

    async extractRawThumbnailUrl(uri: string) {
      if (!uri) return null;
      try {
        const res = await SelectraNative.extractRawThumbnail({ uri });
        if (!res || !res.filePath) return null;
        return {
          url: Capacitor.convertFileSrc(res.filePath),
          orientation:
            typeof res.orientation === 'number' && res.orientation >= 1
              ? res.orientation
              : undefined,
        };
      } catch {
        return null;
      }
    },

    async extractRawPreviewUrl(uri: string) {
      if (!uri) return null;
      try {
        const res = await SelectraNative.extractRawPreview({ uri });
        if (!res || !res.filePath) return null;
        return {
          url: Capacitor.convertFileSrc(res.filePath),
          orientation:
            typeof res.orientation === 'number' && res.orientation >= 1
              ? res.orientation
              : undefined,
        };
      } catch {
        return null;
      }
    },

    async moveToSubfolderTrash(folderId: string, fileUris: string[]) {
      return await SelectraNative.moveToSubfolder({
        folderId,
        subfolderName: '_Vyrazene',
        fileUris,
      });
    },

    async copyToSubfolder(
      folderId: string,
      subfolderName: string,
      fileUris: string[]
    ) {
      return await SelectraNative.copyToSubfolder({
        folderId,
        subfolderName,
        fileUris,
      });
    },

    async moveToSubfolder(
      folderId: string,
      subfolderName: string,
      fileUris: string[]
    ) {
      return await SelectraNative.moveToSubfolder({
        folderId,
        subfolderName,
        fileUris,
      });
    },

    async deleteFilesPermanently(fileUris: string[]) {
      return await SelectraNative.deleteFilesPermanently({ fileUris });
    },

    async triggerHaptic(
      intensity: 'light' | 'medium' | 'heavy',
      kind: string
    ) {
      try {
        await SelectraNative.triggerHaptic({ intensity, kind });
      } catch {
        // Ignore vibration failures
      }
    },

    async googleSignInNative(options) {
      const res = await SelectraNative.googleSignIn({
        webClientId: options.webClientId,
        forceAccountSelect: Boolean(options.forceAccountSelect),
        loginHint: options.loginHint ?? null,
      });
      if (!res || res.cancelled || !res.accessToken) {
        return null;
      }
      return {
        idToken: res.idToken || '',
        accessToken: res.accessToken,
        email: res.email ?? null,
      };
    },

    async silentRefreshDriveToken(options) {
      try {
        const res = await SelectraNative.silentRefreshDriveToken({
          webClientId: options.webClientId,
          invalidateToken: options.invalidateToken ?? null,
        });
        if (!res || !res.available || !res.accessToken) {
          return null;
        }
        return {
          idToken: res.idToken || '',
          accessToken: res.accessToken,
          email: res.email ?? null,
        };
      } catch {
        return null;
      }
    },

    async googleSignOutNative() {
      try {
        await SelectraNative.googleSignOut();
      } catch {
        // Ignore native signout errors
      }
    },

    async getAppBuildInfo() {
      try {
        return await SelectraNative.getAppBuildInfo();
      } catch {
        return null;
      }
    },

    async downloadAndInstallApk(options) {
      return await SelectraNative.downloadAndInstallApk({
        apkUrl: options.apkUrl,
        githubToken: options.githubToken ?? null,
        versionTag: options.versionTag ?? null,
      });
    },

    async installPendingApk() {
      return await SelectraNative.installPendingApk();
    },

    async openExternalUrl(url: string) {
      await SelectraNative.openExternalUrl({ url });
    },

    async sharePhoto(options) {
      return await SelectraNative.sharePhoto(options);
    },

    async listPhotoEditorApps() {
      const res = await SelectraNative.listPhotoEditorApps();
      return Array.isArray(res?.apps) ? res.apps : [];
    },

    async openPhotoInEditor(options) {
      return await SelectraNative.openPhotoInEditor(options);
    },

    async onApkDownloadProgress(listener) {
      const handle = await SelectraNative.addListener(
        'apkDownloadProgress',
        listener
      );
      return () => {
        void handle.remove();
      };
    },

    async onSharePhotoProgress(listener) {
      const handle = await SelectraNative.addListener(
        'sharePhotoProgress',
        listener
      );
      return () => {
        void handle.remove();
      };
    },

    async requestGooglePhotosAuth(options) {
      const res = await SelectraNative.requestGooglePhotosAuth({
        interactive: options?.interactive ?? true,
        forceAccountSelect: Boolean(options?.forceAccountSelect),
        loginHint: options?.loginHint ?? null,
        invalidateToken: options?.invalidateToken ?? null,
      });
      if (!res) return null;
      return res;
    },

    async googlePhotosApiRequest(options) {
      return await SelectraNative.googlePhotosApiRequest({
        method: options.method,
        path: options.path,
        accessToken: options.accessToken,
        body: options.body ?? null,
      });
    },

    async uploadPhotoToGooglePhotos(options) {
      return await SelectraNative.uploadPhotoToGooglePhotos(options);
    },

    async ensureNotificationPermission() {
      try {
        return await SelectraNative.ensureNotificationPermission();
      } catch {
        return { granted: false };
      }
    },

    async enqueueBackgroundJob(job) {
      const res = await SelectraNative.enqueueBackgroundJob({ job });
      return res.job;
    },

    async getBackgroundJobs() {
      try {
        const res = await SelectraNative.getBackgroundJobs();
        return Array.isArray(res?.jobs) ? res.jobs : [];
      } catch {
        return [];
      }
    },

    async cancelBackgroundJob(jobId: string) {
      try {
        const res = await SelectraNative.cancelBackgroundJob({ jobId });
        return Boolean(res?.cancelled);
      } catch {
        return false;
      }
    },

    async retryBackgroundJob(jobId: string, tokens) {
      try {
        const res = await SelectraNative.retryBackgroundJob({
          jobId,
          driveAccessToken: tokens?.driveAccessToken ?? null,
          photosAccessToken: tokens?.photosAccessToken ?? null,
        });
        return Boolean(res?.retried);
      } catch {
        return false;
      }
    },

    async clearCompletedBackgroundJobs() {
      try {
        const res = await SelectraNative.clearCompletedBackgroundJobs();
        return Array.isArray(res?.jobs) ? res.jobs : [];
      } catch {
        return [];
      }
    },

    async consumePendingOpenTab() {
      try {
        const res = await SelectraNative.consumePendingOpenTab();
        return res?.tab || null;
      } catch {
        return null;
      }
    },

    async consumePendingSharedSession() {
      try {
        const res = await SelectraNative.consumePendingSharedSession();
        const session = res?.session;
        if (!session || session.cancelled || !session.folderId) return null;
        return {
          folderId: session.folderId,
          folderName:
            session.folderName || tr('Sdílené fotky', 'Shared photos'),
          ...(session.folderPath ? { folderPath: session.folderPath } : {}),
          isSharedSession: true,
          ...(session.sourceFolderName
            ? { sourceFolderName: session.sourceFolderName }
            : {}),
          ...(typeof session.allResolvedToStorage === 'boolean'
            ? { allResolvedToStorage: session.allResolvedToStorage }
            : {}),
          ...(typeof session.hasStagedCopies === 'boolean'
            ? { hasStagedCopies: session.hasStagedCopies }
            : {}),
          ...(typeof session.sharedCount === 'number'
            ? { sharedCount: session.sharedCount }
            : {}),
          files: Array.isArray(session.files) ? session.files : [],
        };
      } catch {
        return null;
      }
    },

    async onBackgroundJobsUpdated(listener) {
      const handle = await SelectraNative.addListener(
        'backgroundJobsUpdated',
        listener
      );
      return () => {
        void handle.remove();
      };
    },
  };

  window.FrameCullNative = bridge;
}
