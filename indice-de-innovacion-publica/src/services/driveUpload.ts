/**
 * Motor puro de subida directa resumible hacia Google Drive (navegador → Google Drive).
 * No envía headers `Authorization` ni cookies (`withCredentials = false`) y soporta
 * bloques múltiplos de 256 KiB, reanudación ante fallos transitorios y `AbortSignal`.
 */

const GRANULARITY_BYTES = 256 * 1024;
const DEFAULT_CHUNK_SIZE = 4 * 1024 * 1024;
const MAX_TRANSIENT_RETRIES = 3;

export interface DriveUploadOptions {
  chunkSize?: number;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

/** Calcula el hash SHA-256 hexadecimal (64 caracteres) de un File en el navegador. */
export async function computeFileSha256(file: File): Promise<string | null> {
  const subtle = typeof window !== 'undefined' ? window.crypto?.subtle : undefined;
  if (!subtle) return null;
  const buf = await file.arrayBuffer();
  const digest = await subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function alignChunkSize(raw?: number): number {
  const base = raw && raw > 0 ? raw : DEFAULT_CHUNK_SIZE;
  const blocks = Math.max(1, Math.floor(base / GRANULARITY_BYTES));
  return blocks * GRANULARITY_BYTES;
}

function parseRangeEnd(rangeHeader: string | null): number | null {
  if (!rangeHeader) return null;
  const match = /bytes=\d+-(\d+)/i.exec(rangeHeader);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function abortError(): DOMException {
  return new DOMException('Carga cancelada por el usuario.', 'AbortError');
}

function waitWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function sendChunkXhr(
  uploadUrl: string,
  body: Blob | null,
  headers: Record<string, string>,
  onLoadedProgress?: (loadedBytes: number) => void,
  signal?: AbortSignal
): Promise<{ status: number; rangeHeader: string | null }> {
  if (signal?.aborted) return Promise.reject(abortError());

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl, true);
    xhr.withCredentials = false;

    Object.entries(headers).forEach(([k, v]) => {
      xhr.setRequestHeader(k, v);
    });

    const onAbort = () => xhr.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    if (onLoadedProgress) {
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) onLoadedProgress(ev.loaded);
      };
    }

    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      resolve({
        status: xhr.status,
        rangeHeader: xhr.getResponseHeader('Range'),
      });
    };

    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('Error de red al subir archivo directo a Google Drive.'));
    };

    xhr.onabort = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(abortError());
    };

    xhr.send(body);
  });
}

async function queryUploadedOffset(
  uploadUrl: string,
  total: number,
  signal?: AbortSignal
): Promise<{ done: boolean; nextOffset: number } | null> {
  try {
    const res = await sendChunkXhr(
      uploadUrl,
      null,
      { 'Content-Range': `bytes */${total}` },
      undefined,
      signal
    );
    if (res.status === 200 || res.status === 201) {
      return { done: true, nextOffset: total };
    }
    if (res.status === 308) {
      const endByte = parseRangeEnd(res.rangeHeader);
      return { done: false, nextOffset: endByte !== null ? endByte + 1 : 0 };
    }
    return null;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    return null;
  }
}

export async function uploadToDriveResumable(
  uploadUrl: string,
  file: File,
  opts: DriveUploadOptions = {}
): Promise<void> {
  const total = file.size;
  if (total <= 0) {
    throw new Error('El archivo está vacío.');
  }

  const chunkSize = alignChunkSize(opts.chunkSize);
  const contentType = file.type || 'application/octet-stream';
  let offset = 0;
  let retries = 0;

  opts.onProgress?.(0);

  while (offset < total) {
    if (opts.signal?.aborted) throw abortError();

    const end = Math.min(total - 1, offset + chunkSize - 1);
    const chunk = file.slice(offset, end + 1);
    const headers: Record<string, string> = {
      'Content-Type': contentType,
      'Content-Range': `bytes ${offset}-${end}/${total}`,
    };

    let res: { status: number; rangeHeader: string | null } | null = null;
    try {
      res = await sendChunkXhr(
        uploadUrl,
        chunk,
        headers,
        (loaded) => {
          const pct = Math.min(99, Math.round(((offset + loaded) / total) * 100));
          opts.onProgress?.(pct);
        },
        opts.signal
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      res = null;
    }

    if (res && (res.status === 200 || res.status === 201)) {
      opts.onProgress?.(100);
      return;
    }

    if (res && res.status === 308) {
      retries = 0;
      const rangeEnd = parseRangeEnd(res.rangeHeader);
      offset = rangeEnd !== null ? Math.max(offset, rangeEnd + 1) : end + 1;
      const pct = Math.min(99, Math.round((offset / total) * 100));
      opts.onProgress?.(pct);
      continue;
    }

    const isRetryable = res === null || res.status === 429 || res.status >= 500;
    if (!isRetryable || retries >= MAX_TRANSIENT_RETRIES) {
      const codeInfo = res ? ` (HTTP ${res.status})` : '';
      throw new Error(`No se pudo completar la carga directa a Google Drive${codeInfo}.`);
    }

    await waitWithSignal(1000 * 2 ** retries, opts.signal);
    retries += 1;

    const probed = await queryUploadedOffset(uploadUrl, total, opts.signal);
    if (probed) {
      if (probed.done) {
        opts.onProgress?.(100);
        return;
      }
      offset = probed.nextOffset;
    }
  }

  opts.onProgress?.(100);
}
