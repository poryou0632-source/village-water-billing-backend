
import { pool } from "../config/db.js";

// =====================================
// ตรวจสอบ PaymentID
// =====================================

function validatePaymentID(paymentID) {
    if (!/^\d+$/.test(String(paymentID || "")) || Number(paymentID) <= 0) {
        throw new Error("PaymentID ไม่ถูกต้อง");
    }
}

// =====================================
// ฟิลด์ที่อนุญาตให้ประเมิน
// =====================================

const ALLOWED_FIELDS = [
    "BankName",
    "Amount",
    "TransferDate",
    "TransferTime",
    "SenderName",
    "ReceiverName",
    "TransactionRef"
];

// =====================================
// บันทึกผลการตรวจสอบ OCR
// =====================================

export async function savePaymentSlipOcrReview(
    paymentID,
    reviewerID,
    details,
    remark = null
) {
    validatePaymentID(paymentID);

    if (!reviewerID || !Number.isInteger(Number(reviewerID)) || Number(reviewerID) <= 0) {
        throw new Error("ไม่พบข้อมูลผู้ตรวจสอบ");
    }

    if (!Array.isArray(details) || details.length !== ALLOWED_FIELDS.length) {
        throw new Error("ข้อมูลตรวจสอบ OCR ไม่ครบทุกฟิลด์");
    }

    if (remark !== null && String(remark).length > 500) {
        throw new Error("หมายเหตุต้องไม่เกิน 500 ตัวอักษร");
    }

    const seenFields = new Set();

    for (const item of details) {
        if (!item || !ALLOWED_FIELDS.includes(item.FieldName)) {
            throw new Error("พบชื่อฟิลด์ที่ไม่ถูกต้อง");
        }

        if (seenFields.has(item.FieldName)) {
            throw new Error("พบฟิลด์ซ้ำในข้อมูลตรวจสอบ");
        }

        seenFields.add(item.FieldName);

        if (typeof item.IsCorrect !== "boolean") {
            throw new Error("กรุณาระบุผลการตรวจสอบทุกฟิลด์");
        }

        if (
            item.VerifiedValue !== null &&
            item.VerifiedValue !== undefined &&
            typeof item.VerifiedValue !== "string" &&
            typeof item.VerifiedValue !== "number"
        ) {
            throw new Error("รูปแบบค่าที่ตรวจสอบไม่ถูกต้อง");
        }
    }

    if (seenFields.size !== ALLOWED_FIELDS.length) {
        throw new Error("ข้อมูลตรวจสอบ OCR ไม่ครบทุกฟิลด์");
    }

    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        // ตรวจสอบว่า Payment มีอยู่จริง
        const [payments] = await connection.execute(
            `SELECT PaymentID
             FROM payments
             WHERE PaymentID = ?
             LIMIT 1`,
            [paymentID]
        );

        if (!payments.length) {
            throw new Error("ไม่พบรายการชำระเงิน");
        }

        // ดึงผล OCR ต้นฉบับจากฐานข้อมูล
        const [ocrRows] = await connection.execute(
            `SELECT
                BankName,
                Amount,
                DATE_FORMAT(TransferDate, '%Y-%m-%d') AS TransferDate,
                RawTransferDate,
                TIME_FORMAT(TransferTime, '%H:%i:%s') AS TransferTime,
                SenderName,
                ReceiverName,
                TransactionRef
            FROM payment_slip_ocr
            WHERE PaymentID = ?
            LIMIT 1`,
            [paymentID]
        );

        if (!ocrRows.length) {
            throw new Error("ยังไม่พบข้อมูล OCR ของรายการชำระเงินนี้");
        }

        const ocr = ocrRows[0];

        // ตรวจสอบว่า Reviewer เป็น Admin
        const [admins] = await connection.execute(
            `SELECT UserID
             FROM users
             WHERE UserID = ?
               AND Role = 'Admin'
             LIMIT 1`,
            [reviewerID]
        );

        if (!admins.length) {
            throw new Error("ไม่พบข้อมูลผู้ตรวจสอบ");
        }

        // สร้างประวัติการตรวจสอบ
        const [reviewResult] = await connection.execute(
            `INSERT INTO payment_slip_ocr_reviews
                (PaymentID, ReviewerID, Remark)
             VALUES (?, ?, ?)`,
            [
                paymentID,
                reviewerID,
                remark ? String(remark).trim() : null
            ]
        );

        const reviewID = reviewResult.insertId;

        // บันทึกผลตรวจสอบแต่ละฟิลด์
        for (const item of details) {
            const fieldName = item.FieldName;

            const verifiedValue =
                item.VerifiedValue === null ||
                item.VerifiedValue === undefined
                    ? null
                    : String(item.VerifiedValue);

            // TransferDate ใช้วันที่ดิบตามข้อความบนสลิปก่อน
            // หากไม่มี RawTransferDate จึงใช้ TransferDate
            const ocrValue =
                fieldName === "TransferDate"
                    ? (ocr.RawTransferDate || ocr.TransferDate)
                    : ocr[fieldName];

            await connection.execute(
                `INSERT INTO payment_slip_ocr_review_details
                    (
                        ReviewID,
                        FieldName,
                        OCRValue,
                        VerifiedValue,
                        IsCorrect
                    )
                 VALUES (?, ?, ?, ?, ?)`,
                [
                    reviewID,
                    fieldName,
                    ocrValue === null || ocrValue === undefined
                        ? null
                        : String(ocrValue),
                    verifiedValue,
                    item.IsCorrect ? 1 : 0
                ]
            );
        }

        await connection.commit();

        return {
            ReviewID: reviewID,
            PaymentID: Number(paymentID),
            ReviewerID: Number(reviewerID),
            ReviewedFields: details.length,
            CorrectFields: details.filter(item => item.IsCorrect).length,
            IncorrectFields: details.filter(item => !item.IsCorrect).length
        };

    } catch (err) {
        await connection.rollback();
        throw err;

    } finally {
        connection.release();
    }
}

// =====================================
// ดึงผลการตรวจสอบ OCR ล่าสุด
// =====================================

export async function getPaymentSlipOcrReview(paymentID) {
    validatePaymentID(paymentID);

    const [reviews] = await pool.execute(
        `SELECT
            ReviewID,
            PaymentID,
            ReviewerID,
            ReviewedAt,
            Remark
         FROM payment_slip_ocr_reviews
         WHERE PaymentID = ?
         ORDER BY ReviewedAt DESC, ReviewID DESC
         LIMIT 1`,
        [paymentID]
    );

    if (!reviews.length) {
        return null;
    }

    const review = reviews[0];

    const [details] = await pool.execute(
        `SELECT
            FieldName,
            OCRValue,
            VerifiedValue,
            IsCorrect
         FROM payment_slip_ocr_review_details
         WHERE ReviewID = ?
         ORDER BY ReviewDetailID ASC`,
        [review.ReviewID]
    );

    return {
        ...review,
        Details: details.map(item => ({
            ...item,
            IsCorrect: Boolean(item.IsCorrect)
        }))
    };
}
