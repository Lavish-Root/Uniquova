import fs from "fs/promises";
import path from "path";
import crypto from "crypto";

const ALLOWED_FOLDERS = new Set([
  "portfolio",
  "services",
  "industries",
  "selected_work",
  "trusted_founders",
  "hero",
]);

const MIME_TO_EXT: Record<string, string> = {
  jpeg: "jpg",
  jpg: "jpg",
  png: "png",
  webp: "webp",
  gif: "gif",
};

export const MAX_CMS_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_AVATAR_IMAGE_BYTES = 1 * 1024 * 1024; // 1 MB

function matchesMagicBytes(buf: Buffer, ext: string): boolean {
  if (buf.length < 12) return false;

  if (ext === "jpg") {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (ext === "png") {
    return (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    );
  }
  if (ext === "webp") {
    return (
      buf.subarray(0, 4).toString("ascii") === "RIFF" &&
      buf.subarray(8, 12).toString("ascii") === "WEBP"
    );
  }
  if (ext === "gif") {
    const header = buf.subarray(0, 6).toString("ascii");
    return header === "GIF87a" || header === "GIF89a";
  }
  return false;
}

export function validateBase64Image(
  dataUri: string,
  maxBytes: number = MAX_CMS_IMAGE_BYTES
): { ext: string; buffer: Buffer } {
  const match = dataUri.match(/^data:image\/([a-zA-Z0-9]+);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    throw new Error("Unsupported image format. Only JPEG, PNG, WebP, or GIF images are allowed.");
  }

  const rawSubtype = match[1].toLowerCase();
  const ext = MIME_TO_EXT[rawSubtype];
  if (!ext) {
    throw new Error("SVG and unsupported image formats are blocked for security.");
  }

  const buffer = Buffer.from(match[2], "base64");
  if (buffer.length === 0 || buffer.length > maxBytes) {
    throw new Error(`Image exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))}MB.`);
  }

  if (!matchesMagicBytes(buffer, ext)) {
    throw new Error("Uploaded file contents do not match the declared image type.");
  }

  return { ext, buffer };
}

export async function saveBase64Image(
  dataUri: string,
  folder: string,
  prefix: string,
  maxBytes: number = MAX_CMS_IMAGE_BYTES
): Promise<string> {
  if (!dataUri || typeof dataUri !== "string") {
    return dataUri;
  }

  if (!dataUri.startsWith("data:")) {
    return dataUri;
  }

  if (!ALLOWED_FOLDERS.has(folder)) {
    throw new Error("Invalid upload destination folder.");
  }

  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32) || "asset";
  const { ext, buffer } = validateBase64Image(dataUri, maxBytes);
  const filename = `${safePrefix}_${crypto.randomUUID().slice(0, 12)}.${ext}`;
  const targetDir = path.join(process.cwd(), "public", "images", folder);
  await fs.mkdir(targetDir, { recursive: true });
  const targetPath = path.join(targetDir, filename);
  await fs.writeFile(targetPath, buffer);
  return `/images/${folder}/${filename}`;
}
