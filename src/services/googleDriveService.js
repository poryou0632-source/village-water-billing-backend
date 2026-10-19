
const GOOGLE_DRIVE_UPLOAD_URL =
    process.env.GOOGLE_DRIVE_UPLOAD_URL;

const GOOGLE_DRIVE_UPLOAD_TOKEN =
    process.env.GOOGLE_DRIVE_UPLOAD_TOKEN;

const MAX_IMAGE_SIZE = 5 * 1024 * 1024;

export async function uploadMeterImageToGoogleDrive({
    imageBuffer,
    fileName,
    mimeType = "image/jpeg",
    readingId,
    attemptNo
}) {
    if (!GOOGLE_DRIVE_UPLOAD_URL) {
        throw new Error(
            "Missing GOOGLE_DRIVE_UPLOAD_URL environment variable"
        );
    }

    if (!GOOGLE_DRIVE_UPLOAD_TOKEN) {
        throw new Error(
            "Missing GOOGLE_DRIVE_UPLOAD_TOKEN environment variable"
        );
    }

    if (!imageBuffer || !Buffer.isBuffer(imageBuffer)) {
        throw new Error("Invalid image buffer");
    }

    if (imageBuffer.length === 0 || imageBuffer.length > MAX_IMAGE_SIZE) {
        throw new Error("Image must be between 1 byte and 5 MB");
    }

    const allowedTypes = [
        "image/jpeg",
        "image/png",
        "image/webp"
    ];

    if (!allowedTypes.includes(mimeType)) {
        throw new Error("Unsupported image type");
    }

    const safeFileName = String(fileName)
        .split(/[\\/]/)
        .pop()
        .replace(/[^a-zA-Z0-9._-]/g, "_");

    const response = await fetch(GOOGLE_DRIVE_UPLOAD_URL, {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            token: GOOGLE_DRIVE_UPLOAD_TOKEN,
            fileName: safeFileName,
            mimeType,
            imageBase64: imageBuffer.toString("base64"),
            readingId,
            attemptNo
        }),
        signal: AbortSignal.timeout(60000)
    });

    if (!response.ok) {
        throw new Error(
            `Google Drive upload HTTP error: ${response.status}`
        );
    }

    const result = await response.json();

    if (!result.success || !result.fileId) {
        throw new Error(
            `Google Drive upload failed: ${result.message || "Unknown error"}`
        );
    }

    return {
        fileId: result.fileId,
        fileName: result.fileName,
        storage: "google_drive"
    };
}
