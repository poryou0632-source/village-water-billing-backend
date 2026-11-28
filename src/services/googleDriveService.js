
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

const MONTH_NAMES = [
    "01_January",
    "02_February",
    "03_March",
    "04_April",
    "05_May",
    "06_June",
    "07_July",
    "08_August",
    "09_September",
    "10_October",
    "11_November",
    "12_December"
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

function validateYear(value) {
    const year = String(value || "").trim();

    if (!/^\d{4}$/.test(year)) {
        throw new Error("Invalid year. Expected YYYY");
    }

    return year;
}

function validateMonthFolder(value) {
    const month = String(value || "").trim();

    if (!MONTH_NAMES.includes(month)) {
        throw new Error(
            "Invalid month folder. Expected format such as 10_October"
        );
    }

    return month;
}

// ============================================================
// Google Drive Request Helper
// ============================================================

async function sendGoogleDriveRequest(payload, errorPrefix) {
    validateGoogleDriveConfig();

    const response = await fetch(GOOGLE_DRIVE_UPLOAD_URL, {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            ...payload,
            token: GOOGLE_DRIVE_UPLOAD_TOKEN
        }),
        signal: AbortSignal.timeout(60000)
    });

    if (!response.ok) {
        throw new Error(
            `${errorPrefix}: HTTP ${response.status}`
        );
    }

    const result = await response.json();

    if (!result.success) {
        throw new Error(
            result.message || `${errorPrefix}: Unknown error`
        );
    }

    return result;
}

// ============================================================
// Upload Meter Image to Google Drive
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

    const normalizedCustomerName =
        normalizeCustomerFolderName(
            customerName,
            "ไม่ทราบชื่อลูกบ้าน"
        );

    const normalizedCustomerCode =
        normalizeCustomerFolderName(
            customerCode,
            "UNKNOWN"
        );

    const normalizedHouseNo =
        normalizeCustomerFolderName(houseNo, "");

    const normalizedReadingId =
        validatePositiveInteger(readingId, "readingId");

    const normalizedAttemptNo =
        validatePositiveInteger(attemptNo, "attemptNo");

    const payload = {
        action: "uploadMeterImage",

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

    const result = await sendGoogleDriveRequest(
        payload,
        "Google Drive upload failed"
    );

    if (!result.fileId) {
        throw new Error("Google Drive upload failed: Missing fileId");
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
    const normalizedFileId = String(fileId || "").trim();

    if (
        !normalizedFileId ||
        normalizedFileId.length > 200
    ) {
        throw new Error("Invalid Google Drive file ID");
    }

    const result = await sendGoogleDriveRequest({
        action: "getImage",
        fileId: normalizedFileId
    }, "Google Drive image request failed");

    if (!result.imageBase64) {
        throw new Error(
            "Unable to retrieve Google Drive image"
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

// ============================================================
// List Meter Images from Google Drive
//
// Folder structure:
// ROOT / YEAR / MONTH / CUSTOMER / IMAGE
//
// ตัวอย่าง:
// SmartVillage_MeterImages / 2026 / 11_November / CUSTOMER
//
// ไม่ใช้ CreatedAt จากฐานข้อมูล
// ไม่อ่านโฟลเดอร์ รูปภาพ_ตุลาคม หรือ รูปภาพ_พฤศจิกายน
// ============================================================

export async function listMeterImagesFromGoogleDrive({
    year,
    month
} = {}) {
    const payload = {
        action: "listMeterImages"
    };

    // ระบุปีได้ เช่น 2026
    if (year !== undefined && year !== null && year !== "") {
        payload.year = validateYear(year);
    }

    // ระบุเดือนตามชื่อโฟลเดอร์จริง เช่น 11_November
    if (month !== undefined && month !== null && month !== "") {
        payload.month = validateMonthFolder(month);
    }

    const result = await sendGoogleDriveRequest(
        payload,
        "Google Drive list images failed"
    );

    if (!Array.isArray(result.images)) {
        throw new Error(
            "Invalid response from Google Drive: images must be an array"
        );
    }

    const images = result.images.map((image) => {
        if (!image.fileId) {
            throw new Error(
                "Google Drive returned an image without fileId"
            );
        }

        if (
            image.mimeType &&
            !ALLOWED_IMAGE_TYPES.includes(image.mimeType)
        ) {
            throw new Error(
                `Unsupported image type for file ${image.fileId}`
            );
        }

        return {
            fileId: String(image.fileId),
            fileName: String(image.fileName || ""),
            mimeType: image.mimeType || null,

            year: String(image.year || ""),
            month: String(image.month || ""),

            customerFolder: String(
                image.customerFolder || ""
            ),

            folderPath: String(
                image.folderPath || ""
            ),

            readingId: image.readingId || null,
            attemptNo: image.attemptNo || null,

            customerCode: image.customerCode || null,
            customerName: image.customerName || null,
            houseNo: image.houseNo || null
        };
    });

    console.log("Google Drive meter images retrieved:", {
        total: images.length,
        year: payload.year || "all",
        month: payload.month || "all"
    });

    return {
        total: images.length,
        images
    };
}

// ============================================================
// Upload Payment Slip to Google Drive
//
// Folder structure:
// Payment Slips / YEAR / MONTH / CUSTOMER
// ============================================================

export async function uploadPaymentSlipToGoogleDrive({
    imageBuffer,
    fileName,
    mimeType = "image/jpeg",

    paymentID,
    billID,
    customerID,

    billingMonth,
    customerName,
    customerCode,
    houseNo
}) {
    validateGoogleDriveConfig();
    validateImage(imageBuffer, mimeType);

    const normalizedPaymentID =
        validatePositiveInteger(paymentID, "paymentID");

    const normalizedBillID =
        validatePositiveInteger(billID, "billID");

    const normalizedCustomerID =
        validatePositiveInteger(customerID, "customerID");

    const normalizedBillingMonth =
        normalizeReadingMonth(billingMonth);

    const normalizedCustomerName =
        normalizeCustomerFolderName(
            customerName,
            "ไม่ทราบชื่อลูกบ้าน"
        );

    const normalizedCustomerCode =
        normalizeCustomerFolderName(
            customerCode,
            "UNKNOWN"
        );

    const normalizedHouseNo =
        normalizeCustomerFolderName(houseNo, "");

    const safeFileName = sanitizeFileName(
        fileName || `Payment_${normalizedPaymentID}.jpg`
    );

    const payload = {
        action: "uploadPaymentSlip",

        fileName: safeFileName,
        mimeType,
        imageBase64: imageBuffer.toString("base64"),

        paymentID: normalizedPaymentID,
        billID: normalizedBillID,
        customerID: normalizedCustomerID,

        billingMonth: normalizedBillingMonth,
        customerName: normalizedCustomerName,
        customerCode: normalizedCustomerCode,
        houseNo: normalizedHouseNo
    };

    console.log("Uploading payment slip to Google Drive:", {
        paymentID: normalizedPaymentID,
        billID: normalizedBillID,
        customerID: normalizedCustomerID,
        billingMonth: normalizedBillingMonth,
        fileName: safeFileName
    });

    const result = await sendGoogleDriveRequest(
        payload,
        "Google Drive payment slip upload failed"
    );

    if (!result.fileId) {
        throw new Error(
            "Google Drive payment slip upload failed: Missing fileId"
        );
    }

    console.log("Payment slip upload successful:", {
        fileId: result.fileId,
        paymentID: normalizedPaymentID,
        folderPath: result.folderPath || null
    });

    return {
        fileId: result.fileId,
        fileName: result.fileName || safeFileName,
        folderPath: result.folderPath || null,

        paymentID: normalizedPaymentID,
        billID: normalizedBillID,
        customerID: normalizedCustomerID,

        billingMonth: normalizedBillingMonth,
        storage: "google_drive"
    };
}

// ============================================================
// Get Payment Slip from Google Drive
// ============================================================

export async function getPaymentSlipFromGoogleDrive(fileId) {
    const normalizedFileId = String(fileId || "").trim();

    if (
        !normalizedFileId ||
        normalizedFileId.length > 200
    ) {
        throw new Error(
            "Invalid Google Drive payment slip file ID"
        );
    }

    const result = await sendGoogleDriveRequest({
        action: "getPaymentSlip",
        fileId: normalizedFileId
    }, "Google Drive payment slip request failed");

    if (!result.imageBase64) {
        throw new Error(
            "Unable to retrieve Google Drive payment slip"
        );
    }

    if (!ALLOWED_IMAGE_TYPES.includes(result.mimeType)) {
        throw new Error("Unsupported payment slip image type");
    }

    const imageBuffer = Buffer.from(
        result.imageBase64,
        "base64"
    );

    if (
        imageBuffer.length === 0 ||
        imageBuffer.length > MAX_IMAGE_SIZE
    ) {
        throw new Error("Invalid payment slip image size");
    }

    return {
        buffer: imageBuffer,
        mimeType: result.mimeType,
        fileName: result.fileName || "payment-slip"
    };
}

// ============================================================
// Delete Payment Slip from Google Drive
// ============================================================

export async function deletePaymentSlipFromGoogleDrive({
    fileId,
    paymentID
}) {
    const normalizedFileId = String(fileId || "").trim();

    if (
        !normalizedFileId ||
        normalizedFileId.length > 200
    ) {
        throw new Error(
            "Invalid Google Drive payment slip file ID"
        );
    }

    const normalizedPaymentID = validatePositiveInteger(
        paymentID,
        "paymentID"
    );

    const result = await sendGoogleDriveRequest({
        action: "deletePaymentSlip",
        fileId: normalizedFileId,
        paymentID: normalizedPaymentID
    }, "Google Drive payment slip delete failed");

    console.log("Payment slip deleted:", {
        paymentID: normalizedPaymentID,
        fileId: normalizedFileId
    });

    return {
        success: true,
        fileId: normalizedFileId,
        paymentID: normalizedPaymentID
    };
}
