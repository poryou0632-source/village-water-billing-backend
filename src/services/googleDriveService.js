
import path from "node:path";

const GOOGLE_DRIVE_UPLOAD_URL =
    process.env.GOOGLE_DRIVE_UPLOAD_URL;

const GOOGLE_DRIVE_UPLOAD_TOKEN =
    process.env.GOOGLE_DRIVE_UPLOAD_TOKEN;

const MAX_IMAGE_SIZE = 5 * 1024 * 1024;

const ALLOWED_IMAGE_TYPES = [
    "image/jpeg",
    "image/png",
    "image/webp"
];

// ============================================================
// Helpers
// ============================================================

function normalizeReadingMonth(readingMonth) {
    let rawReadingMonth;

    if (readingMonth instanceof Date) {
        rawReadingMonth = readingMonth.toISOString().slice(0, 10);
    } else {
        rawReadingMonth = String(readingMonth || "").trim();
    }

    const match = rawReadingMonth.match(
        /^(\d{4}-(?:0[1-9]|1[0-2]))(?:-\d{2})?(?:T.*)?$/
    );

    if (!match) {
        throw new Error(
            `Invalid readingMonth: ${rawReadingMonth}. ` +
            "Expected YYYY-MM or YYYY-MM-DD"
        );
    }

    return match[1];
}

function sanitizeFileName(fileName) {
    const safeFileName = path.basename(String(fileName || ""))
        .replace(/[^a-zA-Z0-9._-]/g, "_");

    if (
        !safeFileName ||
        safeFileName.length > 150 ||
        safeFileName === "." ||
        safeFileName === ".."
    ) {
        throw new Error("Invalid file name");
    }

    return safeFileName;
}

// ทำความสะอาดข้อมูลสำหรับใช้เป็นชื่อโฟลเดอร์
// ไม่บังคับว่าต้องมีค่าเสมอไป
function normalizeCustomerFolderName(value, fallback = "") {
    const normalized = String(value ?? "")
        .trim()
        .replace(/[\\/:*?"<>|]/g, "_")
        .replace(/[\u0000-\u001F]/g, "")
        .replace(/\s+/g, " ");

    if (!normalized) {
        return fallback;
    }

    return normalized.slice(0, 100);
}

function validateImage(imageBuffer, mimeType) {
    if (!Buffer.isBuffer(imageBuffer)) {
        throw new Error("Invalid image buffer");
    }

    if (
        imageBuffer.length === 0 ||
        imageBuffer.length > MAX_IMAGE_SIZE
    ) {
        throw new Error("Image must be between 1 byte and 5 MB");
    }

    if (!ALLOWED_IMAGE_TYPES.includes(mimeType)) {
        throw new Error("Unsupported image type");
    }
}

function validateGoogleDriveConfig() {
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
}

function validatePositiveInteger(value, fieldName) {
    const number = Number(value);

    if (!Number.isInteger(number) || number <= 0) {
        throw new Error(`Invalid ${fieldName}`);
    }

    return number;
}

// ============================================================
// Upload Meter Image to Google Drive
//
// Folder structure:
// YEAR / MONTH / CUSTOMER CODE_CUSTOMER NAME[_HOUSE NO] / IMAGE
//
// houseNo is optional.
// ============================================================

export async function uploadMeterImageToGoogleDrive({
    imageBuffer,
    fileName,
    mimeType = "image/jpeg",
    readingId,
    attemptNo,
    readingMonth,
    customerName,
    customerCode,
    houseNo
}) {
    validateGoogleDriveConfig();
    validateImage(imageBuffer, mimeType);

    const normalizedReadingMonth =
        normalizeReadingMonth(readingMonth);

    const safeFileName = sanitizeFileName(fileName);

    // ไม่มีชื่อก็ใช้ข้อความสำรองเพื่อไม่ให้การอัปโหลดหยุด
    const normalizedCustomerName =
        normalizeCustomerFolderName(
            customerName,
            "ไม่ทราบชื่อลูกบ้าน"
        );
 
    // หากไม่มีรหัสลูกบ้าน ใช้ข้อความสำรอง
    const normalizedCustomerCode =
        normalizeCustomerFolderName(
            customerCode,
            "UNKNOWN"
        );

    // บ้านเลขที่เป็นข้อมูลไม่บังคับ
    const normalizedHouseNo =
        normalizeCustomerFolderName(houseNo, "");

    const normalizedReadingId =
        validatePositiveInteger(readingId, "readingId");

    const normalizedAttemptNo =
        validatePositiveInteger(attemptNo, "attemptNo");

    const payload = {
        action: "uploadMeterImage",
        token: GOOGLE_DRIVE_UPLOAD_TOKEN,

        fileName: safeFileName,
        mimeType,
        imageBase64: imageBuffer.toString("base64"),

        readingId: normalizedReadingId,
        attemptNo: normalizedAttemptNo,
        readingMonth: normalizedReadingMonth,

        customerName: normalizedCustomerName,
        customerCode: normalizedCustomerCode,
        houseNo: normalizedHouseNo
    };

    console.log("Uploading meter image to Google Drive:", {
        readingId: normalizedReadingId,
        attemptNo: normalizedAttemptNo,
        readingMonth: normalizedReadingMonth,
        customerName: normalizedCustomerName,
        customerCode: normalizedCustomerCode,
        houseNo: normalizedHouseNo || "(not provided)",
        fileName: safeFileName
    });

    const response = await fetch(GOOGLE_DRIVE_UPLOAD_URL, {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify(payload),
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
            `Google Drive upload failed: ${
                result.message || "Unknown error"
            }`
        );
    }

    console.log("Google Drive upload successful:", {
        fileId: result.fileId,
        fileName: result.fileName || safeFileName,
        folderPath: result.folderPath || null
    });

    return {
        fileId: result.fileId,
        fileName: result.fileName || safeFileName,
        folderPath: result.folderPath || null,
        readingMonth: normalizedReadingMonth,
        customerName: normalizedCustomerName,
        customerCode: normalizedCustomerCode,
        houseNo: normalizedHouseNo || null,
        storage: "google_drive"
    };
}

// ============================================================
// Get Meter Image from Google Drive
// ============================================================

export async function getMeterImageFromGoogleDrive(fileId) {
    validateGoogleDriveConfig();

    const normalizedFileId = String(fileId || "").trim();

    if (
        !normalizedFileId ||
        normalizedFileId.length > 200
    ) {
        throw new Error("Invalid Google Drive file ID");
    }

    const response = await fetch(GOOGLE_DRIVE_UPLOAD_URL, {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            action: "getImage",
            token: GOOGLE_DRIVE_UPLOAD_TOKEN,
            fileId: normalizedFileId
        }),
        signal: AbortSignal.timeout(60000)
    });

    if (!response.ok) {
        throw new Error(
            `Google Drive image request failed: HTTP ${response.status}`
        );
    }

    const result = await response.json();

    if (!result.success || !result.imageBase64) {
        throw new Error(
            result.message || "Unable to retrieve Google Drive image"
        );
    }

    if (!ALLOWED_IMAGE_TYPES.includes(result.mimeType)) {
        throw new Error("Unsupported image type");
    }

    const imageBuffer = Buffer.from(
        result.imageBase64,
        "base64"
    );

    if (
        imageBuffer.length === 0 ||
        imageBuffer.length > MAX_IMAGE_SIZE
    ) {
        throw new Error("Invalid image size");
    }

    return {
        buffer: imageBuffer,
        mimeType: result.mimeType,
        fileName: result.fileName || "meter-image"
    };
}
