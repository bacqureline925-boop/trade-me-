const CHUNK_SIZE_BYTES = 8 * 1024 * 1024; // 8 MB per chunk (safely below reverse-proxy caps)

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export interface UploadedFileRef {
  uploadId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

/**
 * Streams any browser File of arbitrary size to the backend in sequential 8 MB binary chunks.
 * Uses File.slice so multi-hundred-MB or GB files never spike browser memory.
 */
export async function uploadFileInChunks(
  file: File,
  onProgress?: (label: string) => void,
): Promise<UploadedFileRef> {
  const mimeType = file.type || 'application/octet-stream';
  const initRes = await fetch('/api/knowledge/upload/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fileName: file.name,
      mimeType,
      totalSize: file.size,
    }),
  });
  const initJson = (await initRes.json().catch(() => ({}))) as {
    uploadId?: string;
    error?: string;
  };
  if (!initRes.ok || !initJson.uploadId) {
    throw new Error(initJson.error || 'Could not start file upload.');
  }

  const uploadId = initJson.uploadId;
  const totalBytes = Math.max(1, file.size);
  const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE_BYTES));

  for (let index = 0; index < totalChunks; index++) {
    const start = index * CHUNK_SIZE_BYTES;
    const end = Math.min(file.size, start + CHUNK_SIZE_BYTES);
    const slice = file.slice(start, end);
    const pct = Math.min(100, Math.round((end / totalBytes) * 100));
    onProgress?.(
      `Uploading ${file.name} (${pct}% · ${formatFileSize(end)} / ${formatFileSize(file.size)})`,
    );

    const chunkRes = await fetch(
      `/api/knowledge/upload/chunk?uploadId=${encodeURIComponent(uploadId)}&index=${index}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: slice,
      },
    );
    if (!chunkRes.ok) {
      const errJson = (await chunkRes.json().catch(() => ({}))) as { error?: string };
      throw new Error(errJson.error || `Failed uploading chunk ${index + 1} of ${totalChunks}.`);
    }
  }

  return {
    uploadId,
    fileName: file.name,
    mimeType,
    sizeBytes: file.size,
  };
}
