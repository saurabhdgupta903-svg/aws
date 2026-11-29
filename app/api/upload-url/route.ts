import { NextRequest, NextResponse } from "next/server";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { randomUUID } from "crypto";
import {
  ALLOWED_IMAGE_MIME_TO_EXT,
  MAX_COMPRESSED_IMAGE_BYTES,
  normalizeDeclaredMime,
} from "@/lib/image-validation";

export async function POST(req: NextRequest) {
  let body: { contentType?: unknown; fileSize?: unknown };
  try {
    body = (await req.json()) as {
      contentType?: unknown;
      fileSize?: unknown;
    };
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  if (typeof body.contentType !== "string" || !body.contentType.trim()) {
    return NextResponse.json(
      { error: "contentType is required." },
      { status: 400 }
    );
  }

  const contentType = normalizeDeclaredMime(body.contentType);
  const ext = ALLOWED_IMAGE_MIME_TO_EXT[contentType];
  if (!ext) {
    const isHeic =
      contentType === "image/heic" || contentType === "image/heif";
    return NextResponse.json(
      {
        error: isHeic
          ? "HEIC/HEIF images are not supported directly. Please convert to JPEG, PNG, or WebP."
          : "Unsupported contentType. Allowed: image/jpeg, image/png, image/webp.",
      },
      { status: 415 }
    );
  }

  if (
    typeof body.fileSize !== "number" ||
    !Number.isFinite(body.fileSize) ||
    body.fileSize <= 0
  ) {
    return NextResponse.json(
      { error: "Invalid fileSize. Must be a positive number of bytes." },
      { status: 400 }
    );
  }

  if (body.fileSize > MAX_COMPRESSED_IMAGE_BYTES) {
    return NextResponse.json(
      { error: "Image exceeds 2 MB size limit." },
      { status: 413 }
    );
  }

  const bucket = process.env.S3_BUCKET?.trim();
  if (!bucket) {
    return NextResponse.json({
      uploadUrl: null,
      photoKey: null,
      mockUpload: true,
    });
  }

  try {
    const region = process.env.AWS_REGION?.trim() || "ap-south-1";
    const photoKey = `reports/${Date.now()}-${randomUUID()}.${ext}`;

    const s3 = new S3Client({ region });
    const command = new PutObjectCommand({
      Bucket: bucket,
      Key: photoKey,
      ContentType: contentType,
      ContentLength: body.fileSize,
    });

    const uploadUrl = await getSignedUrl(s3, command, { expiresIn: 120 });

    return NextResponse.json({
      uploadUrl,
      photoKey,
      mockUpload: false,
    });
  } catch (err) {
    console.error(
      "[POST /api/upload-url] S3 presign error:",
      err instanceof Error ? err.message : "unknown"
    );
    return NextResponse.json(
      { error: "Failed to prepare photo upload URL." },
      { status: 500 }
    );
  }
}
