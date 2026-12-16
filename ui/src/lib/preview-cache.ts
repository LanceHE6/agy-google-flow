import type { MediaPreviewEntry } from "./studio-types";

export const MAX_IMAGE_CACHE_ENTRIES = 24;
export const MAX_VIDEO_DATAURL_ENTRIES = 1;

function isVideoDataUrl(url?: string | null): boolean {
  return typeof url === "string" && /^data:video\//i.test(url);
}

function hasHeavyPayload(entry?: MediaPreviewEntry): boolean {
  if (!entry) return false;
  return Boolean(entry.dataUrl || entry.posterDataUrl);
}

/**
 * Strip heavy base64 video dataUrl from an entry while preserving lightweight
 * poster thumbnail and localhost streamUrl metadata.
 */
function stripVideoDataUrl(entry: MediaPreviewEntry): MediaPreviewEntry {
  if (!isVideoDataUrl(entry.dataUrl)) return entry;
  return {
    ...entry,
    dataUrl: null,
    previewable: Boolean(entry.streamUrl),
  };
}

/**
 * Insert or update an entry in previewCache with strict LRU eviction:
 * - At most MAX_VIDEO_DATAURL_ENTRIES (1) video base64 dataUrl in memory at any time.
 * - At most MAX_IMAGE_CACHE_ENTRIES (24) image/poster entries retained in memory.
 * - Pinned paths (e.g. currently open Lightbox media) are never evicted.
 */
export function setPreviewCacheEntry(
  prev: Record<string, MediaPreviewEntry>,
  filePath: string,
  entry: MediaPreviewEntry,
  options?: {
    pinnedPaths?: Iterable<string>;
    maxImageEntries?: number;
    maxVideoDataUrlEntries?: number;
  }
): Record<string, MediaPreviewEntry> {
  if (!filePath) return prev;
  const pinned = new Set<string>(options?.pinnedPaths || []);
  pinned.add(filePath);
  const maxImages = Math.max(1, options?.maxImageEntries ?? MAX_IMAGE_CACHE_ENTRIES);
  const maxVideos = Math.max(0, options?.maxVideoDataUrlEntries ?? MAX_VIDEO_DATAURL_ENTRIES);

  // Move updated key to the end (most-recently-used position)
  const next: Record<string, MediaPreviewEntry> = {};
  for (const [k, v] of Object.entries(prev)) {
    if (k !== filePath) {
      next[k] = v;
    }
  }
  next[filePath] = entry;

  // 1. Enforce strict video Base64 dataUrl cap (LRU order: oldest first)
  const videoKeys = Object.keys(next).filter((k) => isVideoDataUrl(next[k]?.dataUrl));
  if (videoKeys.length > maxVideos) {
    let remaining = videoKeys.length;
    for (const k of videoKeys) {
      if (remaining <= maxVideos) break;
      if (pinned.has(k)) continue;
      next[k] = stripVideoDataUrl(next[k]);
      remaining -= 1;
    }
  }

  // 2. Enforce LRU cap on image/poster entries
  const heavyKeys = Object.keys(next).filter((k) => hasHeavyPayload(next[k]) && !next[k]?.loading);
  if (heavyKeys.length > maxImages) {
    let excess = heavyKeys.length - maxImages;
    for (const k of heavyKeys) {
      if (excess <= 0) break;
      if (pinned.has(k)) continue;
      delete next[k];
      excess -= 1;
    }
  }

  return next;
}

/**
 * Release all video Base64 dataUrls from previewCache except an optional keepPath
 * (called when closing Lightbox or switching media so multi-MB video strings are GC'd immediately).
 */
export function releaseVideoDataUrls(
  prev: Record<string, MediaPreviewEntry>,
  keepPath?: string | null
): Record<string, MediaPreviewEntry> {
  let changed = false;
  const next: Record<string, MediaPreviewEntry> = {};
  for (const [k, v] of Object.entries(prev)) {
    if (k !== keepPath && isVideoDataUrl(v?.dataUrl)) {
      next[k] = stripVideoDataUrl(v);
      changed = true;
    } else {
      next[k] = v;
    }
  }
  return changed ? next : prev;
}
