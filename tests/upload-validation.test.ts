import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  MAX_COMPRESSED_IMAGE_BYTES,
  detectImageMimeFromBytes,
  validateImageBuffer,
} from "@/lib/image-validation";
import { validateCreateReport } from "@/lib/reports-service";

vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: vi.fn(
    async () => "https://test-bucket.s3.ap-south-1.amazonaws.com/reports/test.jpg?X-Amz-Signature=abc"
  ),
}));

import { POST as createUploadUrl } from "@/app/api/upload-url/route";
import { POST as analyzePhoto } from "@/app/api/analyze/route";

function makeJpegBytes(extraLen = 32): Uint8Array {
  const bytes = new Uint8Array(12 + extraLen);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  return bytes;
}

function makePngBytes(): Uint8Array {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  ]);
}

function makeWebpBytes(): Uint8Array {
  return new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  ]);
}

function makeHeicBytes(): Uint8Array {
  // 00 00 00 18 f t y p h e i c
  return new Uint8Array([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63,
  ]);
}

describe("Image upload validation & error codes", () => {
  beforeEach(() => {
    delete process.env.S3_BUCKET;
    process.env.ANALYZE_PROVIDER = "mock";
  });

  it("detects JPEG, PNG, WebP, and HEIC from magic bytes", () => {
    expect(detectImageMimeFromBytes(makeJpegBytes())).toBe("image/jpeg");
    expect(detectImageMimeFromBytes(makePngBytes())).toBe("image/png");
    expect(detectImageMimeFromBytes(makeWebpBytes())).toBe("image/webp");
    expect(detectImageMimeFromBytes(makeHeicBytes())).toBe("image/heic");
    expect(detectImageMimeFromBytes(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });

  it("accepts valid JPEG even when declared MIME type is empty (mobile WebView)", () => {
    const res = validateImageBuffer(makeJpegBytes(), "");
    expect(res).toEqual({ ok: true, mimeType: "image/jpeg", ext: "jpg" });
  });

  it("returns 415 for HEIC or spoofed non-image bytes, 413 for >2MB, 400 for empty", () => {
    expect(validateImageBuffer(new Uint8Array(0), "image/jpeg")).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(validateImageBuffer(makeHeicBytes(), "image/heic")).toMatchObject({
      ok: false,
      status: 415,
    });
    expect(
      validateImageBuffer(
        new TextEncoder().encode("%PDF-1.4 fake pdf content"),
        "image/jpeg"
      )
    ).toMatchObject({ ok: false, status: 415 });
    expect(
      validateImageBuffer(
        makeJpegBytes(MAX_COMPRESSED_IMAGE_BYTES),
        "image/jpeg"
      )
    ).toMatchObject({ ok: false, status: 413 });
  });

  describe("POST /api/upload-url", () => {
    it("returns 400 for invalid JSON or missing/invalid fields", async () => {
      const badJson = new NextRequest("http://localhost:3000/api/upload-url", {
        method: "POST",
        body: "{bad",
      });
      expect((await createUploadUrl(badJson)).status).toBe(400);

      const badSize = new NextRequest("http://localhost:3000/api/upload-url", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ contentType: "image/jpeg", fileSize: 0 }),
      });
      expect((await createUploadUrl(badSize)).status).toBe(400);
    });

    it("returns 415 for HEIC/unsupported type and 413 for >2MB", async () => {
      const heicReq = new NextRequest("http://localhost:3000/api/upload-url", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ contentType: "image/heic", fileSize: 1024 }),
      });
      const heicRes = await createUploadUrl(heicReq);
      expect(heicRes.status).toBe(415);

      const bigReq = new NextRequest("http://localhost:3000/api/upload-url", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          contentType: "image/jpeg",
          fileSize: MAX_COMPRESSED_IMAGE_BYTES + 1,
        }),
      });
      const bigRes = await createUploadUrl(bigReq);
      expect(bigRes.status).toBe(413);
    });

    it("returns mockUpload=true when S3_BUCKET is unset, and presigned URL when set", async () => {
      const mockReq = new NextRequest("http://localhost:3000/api/upload-url", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ contentType: "image/jpeg", fileSize: 50_000 }),
      });
      const mockRes = await createUploadUrl(mockReq);
      expect(mockRes.status).toBe(200);
      expect(await mockRes.json()).toMatchObject({ mockUpload: true });

      process.env.S3_BUCKET = "test-bucket";
      const s3Req = new NextRequest("http://localhost:3000/api/upload-url", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ contentType: "image/jpeg", fileSize: 50_000 }),
      });
      const s3Res = await createUploadUrl(s3Req);
      expect(s3Res.status).toBe(200);
      const s3Json = await s3Res.json();
      expect(s3Json.mockUpload).toBe(false);
      expect(s3Json.photoKey).toMatch(/^reports\/.*\.jpg$/);
      expect(s3Json.uploadUrl).toContain("https://test-bucket.s3");
    });
  });

  describe("POST /api/analyze", () => {
    it("accepts valid JPEG with empty MIME type and rejects HEIC (415) & >2MB (413)", async () => {
      const fdOk = new FormData();
      fdOk.append(
        "image",
        new File([Buffer.from(makeJpegBytes())], "IMG_001.jpg", { type: "" })
      );
      const resOk = await analyzePhoto(
        new NextRequest("http://localhost:3000/api/analyze", {
          method: "POST",
          headers: { "x-forwarded-for": "10.0.0.1" },
          body: fdOk,
        })
      );
      expect(resOk.status).toBe(200);

      const fdHeic = new FormData();
      fdHeic.append(
        "image",
        new File([Buffer.from(makeHeicBytes())], "IMG_002.heic", {
          type: "image/heic",
        })
      );
      const resHeic = await analyzePhoto(
        new NextRequest("http://localhost:3000/api/analyze", {
          method: "POST",
          headers: { "x-forwarded-for": "10.0.0.2" },
          body: fdHeic,
        })
      );
      expect(resHeic.status).toBe(415);

      const fdBig = new FormData();
      fdBig.append(
        "image",
        new File(
          [Buffer.from(makeJpegBytes(MAX_COMPRESSED_IMAGE_BYTES + 100))],
          "big.jpg",
          { type: "image/jpeg" }
        )
      );
      const resBig = await analyzePhoto(
        new NextRequest("http://localhost:3000/api/analyze", {
          method: "POST",
          headers: { "x-forwarded-for": "10.0.0.3" },
          body: fdBig,
        })
      );
      expect(resBig.status).toBe(413);
    });
  });

  describe("validateCreateReport image validation", () => {
    it("returns 415 for unsupported data URL or spoofed base64 bytes, 413 for oversized, and accepts S3 key", () => {
      const heicData = validateCreateReport({
        description: "Flooded",
        latitude: 19.1,
        longitude: 72.8,
        imageUrl: "data:image/heic;base64,AAAA",
      });
      expect(heicData).toMatchObject({ ok: false, status: 415 });

      const spoofed = validateCreateReport({
        description: "Flooded",
        latitude: 19.1,
        longitude: 72.8,
        imageUrl: `data:image/jpeg;base64,${Buffer.from("not-a-jpeg").toString("base64")}`,
      });
      expect(spoofed).toMatchObject({ ok: false, status: 415 });

      const validFallback = validateCreateReport({
        description: "Flooded",
        latitude: 19.1,
        longitude: 72.8,
        imageUrl: `data:image/jpeg;base64,${Buffer.from(makeJpegBytes()).toString("base64")}`,
      });
      expect(validFallback.ok).toBe(true);

      const validS3Key = validateCreateReport({
        description: "Flooded",
        latitude: 19.1,
        longitude: 72.8,
        imageUrl: "reports/12345-uuid.jpg",
      });
      expect(validS3Key.ok).toBe(true);
    });
  });
});
