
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
    attemptNo,
    readingMonth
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

    if (
        imageBuffer.length === 0 ||
        imageBuffer.length > MAX_IMAGE_SIZE
    ) {
        throw new Error("Image must be between 1 byte and 5 MB");
    }

    // Normalize ReadingMonth from TiDB to YYYY-MM
    let rawReadingMonth;

    if (readingMonth instanceof Date) {
        rawReadingMonth = readingMonth.toISOString().slice(0, 10);
    } else {
        rawReadingMonth = String(readingMonth || "").trim();
    }

    const monthMatch = rawReadingMonth.match(
        /^(\d{4}-(0[1-9]|1[0-2]))(?:-\d{2})?(?:[T ].*)?$/
    );

    if (!monthMatch) {
        throw new Error(
            `Invalid readingMonth: ${rawReadingMonth}. Expected YYYY-MM or YYYY-MM-DD`
        );
    }

    const normalizedReadingMonth = monthMatch[1];

    const allowedTypes = [
        "image/jpeg",
        "image/png",
        "image/webp"
    ];

    if (!allowedTypes.includes(mimeType)) {
        throw new Error("Unsupported image type");
    }

    const safeFileName = String(fileName || "")
        .split(/[\\/]/)
        .pop()
        .replace(/[^a-zA-Z0-9._-]/g, "_");

    if (!safeFileName || safeFileName.length > 150) {
        throw new Error("Invalid file name");
    }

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
            attemptNo,
            readingMonth: normalizedReadingMonth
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
        folderPath: result.folderPath,
        readingMonth: result.readingMonth,
        storage: "google_drive"
    };
}
