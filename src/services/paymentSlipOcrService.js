import { pool } from "../config/db.js";

// ============================================================
// VALIDATE PAYMENT ID
// ============================================================

function validatePaymentID(paymentID) {
    const id = Number(paymentID);

    if (!Number.isSafeInteger(id) || id <= 0) {
        throw new Error("PaymentID ไม่ถูกต้อง");
    }

    return id;
}

// ============================================================
// CREATE OCR RECORD
// ============================================================

export async function createPaymentSlipOcr(paymentID) {
    const id = validatePaymentID(paymentID);

    await pool.query(
        `
        INSERT INTO payment_slip_ocr (
            PaymentID,
            OCRStatus
        )
        VALUES (?, 'Pending')
        ON DUPLICATE KEY UPDATE
            PaymentID = VALUES(PaymentID)
        `,
        [id]
    );

    return {
        PaymentID: id,
        OCRStatus: "Pending"
    };
}

// ============================================================
// UPDATE OCR STATUS
// ============================================================

export async function updatePaymentSlipOcrStatus(
    paymentID,
    status,
    errorMessage = null
) {
    const id = validatePaymentID(paymentID);

    const allowedStatuses = [
        "Pending",
        "Processing",
        "Success",
        "ReviewRequired",
        "Failed"
    ];

    if (!allowedStatuses.includes(status)) {
        throw new Error("OCRStatus ไม่ถูกต้อง");
    }

    const [result] = await pool.query(
        `
        UPDATE payment_slip_ocr
        SET
            OCRStatus = ?,
            ErrorMessage = ?
        WHERE PaymentID = ?
        `,
        [
            status,
            errorMessage
                ? String(errorMessage).slice(0, 5000)
                : null,
            id
        ]
    );

    if (result.affectedRows === 0) {
        throw new Error("ไม่พบรายการ OCR ของ Payment นี้");
    }

    return true;
}

// ============================================================
// SAVE OCR RESULT
// ============================================================

export async function savePaymentSlipOcrResult(
    paymentID,
    result
) {
    const id = validatePaymentID(paymentID);

    const data = result?.data;

    if (!data || typeof data !== "object") {
        throw new Error("ไม่พบข้อมูล OCR");
    }

    const allowedStatuses = [
        "Success",
        "ReviewRequired"
    ];

    if (!allowedStatuses.includes(result.status)) {
        throw new Error("สถานะผล OCR ไม่ถูกต้อง");
    }

    const [updateResult] = await pool.query(
        `
        UPDATE payment_slip_ocr
        SET
            OCRStatus = ?,
            BankName = ?,
            Amount = ?,
            TransferDate = ?,
            RawTransferDate = ?,
            TransferTime = ?,
            SenderName = ?,
            ReceiverName = ?,
            TransactionRef = ?,
            OCRConfidence = ?,
            SelectedVariant = ?,
            RawText = ?,
            ErrorMessage = NULL
        WHERE PaymentID = ?
        `,
        [
            result.status,
            data.bankName || null,
            data.amount ?? null,
            data.transferDate || null,
            data.rawDateText || null,
            data.transferTime || null,
            data.senderName || null,
            data.receiverName || null,
            data.transactionRef || null,
            data.ocrConfidence ?? null,
            result.ocr?.selectedVariant || null,
            result.ocr?.rawText || null,
            id
        ]
    );

    if (updateResult.affectedRows === 0) {
        throw new Error("ไม่พบรายการ OCR สำหรับบันทึกผล");
    }

    return true;
}

// ============================================================
// GET OCR RESULT
// ป้องกันปัญหา Timezone ของ DATE และ TIME
// ============================================================

export async function getPaymentSlipOcrResult(paymentID) {
    const id = validatePaymentID(paymentID);

    const [rows] = await pool.query(
        `
        SELECT
            OCRID,
            PaymentID,
            OCRStatus,
            BankName,
            Amount,
            DATE_FORMAT(TransferDate, '%Y-%m-%d') AS TransferDate,
            RawTransferDate,
            TIME_FORMAT(TransferTime, '%H:%i:%s') AS TransferTime,
            SenderName,
            ReceiverName,
            TransactionRef,
            OCRConfidence,
            SelectedVariant,
            RawText,
            ErrorMessage,
            CreatedAt,
            UpdatedAt
        FROM payment_slip_ocr
        WHERE PaymentID = ?
        LIMIT 1
        `,
        [id]
    );

    return rows[0] || null;
}

// ============================================================
// RESET INTERRUPTED OCR JOBS
// เรียกตอน Backend เริ่มทำงาน
// ============================================================

export async function resetInterruptedPaymentSlipOcrJobs() {
    const [result] = await pool.query(
        `
        UPDATE payment_slip_ocr
        SET
            OCRStatus = 'Pending',
            ErrorMessage = 'OCR job interrupted by server restart'
        WHERE OCRStatus = 'Processing'
        `
    );

    console.log(
        `[Slip OCR] Reset interrupted jobs: ${result.affectedRows}`
    );

    return result.affectedRows;
}

// ============================================================
// GET PENDING OCR JOBS
// ============================================================

export async function getPendingPaymentSlipOcrJobs(limit = 20) {
    const safeLimit = Math.min(
        Math.max(Number(limit) || 20, 1),
        100
    );

    const [rows] = await pool.query(
        `
        SELECT
            o.PaymentID,
            p.GoogleDriveFileID
        FROM payment_slip_ocr o
        INNER JOIN payments p
            ON p.PaymentID = o.PaymentID
        WHERE o.OCRStatus = 'Pending'
          AND p.GoogleDriveFileID IS NOT NULL
          AND p.GoogleDriveFileID != ''
        ORDER BY o.CreatedAt ASC
        LIMIT ?
        `,
        [safeLimit]
    );

    return rows;
}
