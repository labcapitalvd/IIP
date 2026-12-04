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

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Fallback(data: Uint8Array): string {
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLen = data.length * 8;
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  return Array.from(h, (v) => v.toString(16).padStart(8, '0')).join('');
}

/** Calcula el hash SHA-256 hexadecimal (64 caracteres) de un File en el navegador. */
export async function computeFileSha256(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const subtle = typeof window !== 'undefined' ? window.crypto?.subtle : undefined;
  if (subtle) {
    const digest = await subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return sha256Fallback(new Uint8Array(buf));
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
