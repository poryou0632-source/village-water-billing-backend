import { pool } from "../src/config/db.js";

import {
    createPaymentSlipOcr,
    getPaymentSlipOcrResult
} from "../src/services/paymentSlipOcrService.js";

import {
    enqueuePaymentSlipOcr
} from "../src/services/paymentSlipOcrBackgroundService.js";

import {
    stopSlipOCREvaluationWorker
} from "../src/services/slipOcrEvaluationService.js";

const PAYMENT_ID = 150001;

async function main() {
    try {
        console.log("Starting Slip OCR Backfill:", PAYMENT_ID);

        // 1. ตรวจสอบ Payment เดิม
        const [payments] = await pool.query(
            `
            SELECT
                PaymentID,
                Status,
                GoogleDriveFileID
            FROM payments
            WHERE PaymentID = ?
            LIMIT 1
            `,
            [PAYMENT_ID]
        );

        const payment = payments[0];

        if (!payment) {
            throw new Error("ไม่พบ PaymentID นี้");
        }

        if (!payment.GoogleDriveFileID) {
            throw new Error("Payment นี้ไม่มี GoogleDriveFileID");
        }

        console.log("Payment found:", {
            PaymentID: payment.PaymentID,
            Status: payment.Status
        });

        // 2. ตรวจสอบ OCR เดิม
        const existingOcr =
            await getPaymentSlipOcrResult(PAYMENT_ID);

        if (existingOcr) {
            throw new Error(
                `พบ OCR record อยู่แล้ว: ${existingOcr.OCRStatus} — ยกเลิกเพื่อป้องกันข้อมูลเดิมถูกเขียนทับ`
            );
        }

        // 3. สร้าง OCR record
        await createPaymentSlipOcr(PAYMENT_ID);

        console.log("OCR record created: Pending");

        // 4. ส่งเข้าประมวลผล
        const result = await enqueuePaymentSlipOcr(
            PAYMENT_ID,
            payment.GoogleDriveFileID
        );

        console.log("OCR worker result:", result?.status ?? "Failed");

        // 5. ตรวจสอบผลที่บันทึกในฐานข้อมูล
        const savedOcr =
            await getPaymentSlipOcrResult(PAYMENT_ID);

        console.log("Saved OCR Result:", savedOcr);

        // 6. ตรวจสอบว่า Payment ไม่ถูกเปลี่ยนสถานะ
        const [checkPayment] = await pool.query(
            `
            SELECT PaymentID, Status
            FROM payments
            WHERE PaymentID = ?
            `,
            [PAYMENT_ID]
        );

        console.log("Payment status after OCR:", checkPayment[0]);

    } catch (error) {
        console.error("Backfill Error:", error.message);
        process.exitCode = 1;

    } finally {
        try {
            await stopSlipOCREvaluationWorker();
        } catch (error) {
            console.error("Worker shutdown warning:", error.message);
        }

        await pool.end();
    }
}

main();
