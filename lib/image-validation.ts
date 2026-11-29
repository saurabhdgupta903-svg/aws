export const MAX_COMPRESSED_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB

export const ALLOWED_IMAGE_MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export type DetectedImageMime =
  | "image/jpeg"
  | "image/png"
  | "image/webp"
  | "image/heic"
  | "image/gif"
  | null;

export interface ImageValidationSuccess {
  ok: true;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  ext: string;
}

export interface ImageValidationFailure {
  ok: false;
  status: 400 | 413 | 415;
  error: string;
}

export type ImageValidationResult =
  | ImageValidationSuccess
  | ImageValidationFailure;

const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "mif1", "msf1"]);

/**
 * Detect actual image format from file magic bytes rather than trusting
 * client-supplied filename extensions or empty mobile MIME types.
 */
export function detectImageMimeFromBytes(bytes: Uint8Array): DetectedImageMime {
  if (bytes.byteLength < 12) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  // WebP: "RIFF" .... "WEBP"
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  // GIF: "GIF87a" or "GIF89a"
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif";
  }

  // ISO BMFF / HEIC: "ftyp" at offset 4..7 followed by brand
  if (
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (HEIC_BRANDS.has(brand)) {
      return "image/heic";
    }
  }

  return null;
}

export function normalizeDeclaredMime(mime?: string | null): string {
  const clean = (mime ?? "").split(";")[0].trim().toLowerCase();
  if (clean === "image/jpg") return "image/jpeg";
  if (clean === "application/octet-stream" || clean === "binary/octet-stream") {
    return "";
  }
  return clean;
}

export function validateImageBuffer(
  bytes: Uint8Array,
  declaredMimeType?: string | null,
  maxBytes = MAX_COMPRESSED_IMAGE_BYTES
): ImageValidationResult {
  if (!bytes || bytes.byteLength === 0) {
    return {
      ok: false,
      status: 400,
      error: "Image file is empty or missing.",
    };
  }

  if (bytes.byteLength > maxBytes) {
    const maxMb = (maxBytes / (1024 * 1024)).toFixed(0);
    return {
      ok: false,
      status: 413,
      error: `Image exceeds ${maxMb} MB size limit.`,
    };
  }

  const declared = normalizeDeclaredMime(declaredMimeType);
  if (declared === "image/heic" || declared === "image/heif") {
    return {
      ok: false,
      status: 415,
      error:
        "HEIC/HEIF images are not supported directly. Please convert to JPEG, PNG, or WebP.",
    };
  }

  const detected = detectImageMimeFromBytes(bytes);
  if (detected === "image/heic") {
    return {
      ok: false,
      status: 415,
      error:
        "HEIC/HEIF images are not supported directly. Please convert to JPEG, PNG, or WebP.",
    };
  }

  if (!detected || !(detected in ALLOWED_IMAGE_MIME_TO_EXT)) {
    return {
      ok: false,
      status: 415,
      error: "Unsupported image format. Allowed: JPEG, PNG, WebP.",
    };
  }

  if (declared && !(declared in ALLOWED_IMAGE_MIME_TO_EXT)) {
    return {
      ok: false,
      status: 415,
      error: "Unsupported image content type. Allowed: JPEG, PNG, WebP.",
    };
  }

  return {
    ok: true,
    mimeType: detected as "image/jpeg" | "image/png" | "image/webp",
    ext: ALLOWED_IMAGE_MIME_TO_EXT[detected],
  };
}
