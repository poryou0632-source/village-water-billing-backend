import { getPaymentSlipFromGoogleDrive } from "../services/googleDriveService.js";

import {
    createPayment,
    recordCashPayment,
    getPaymentByBillId,
    getPayments,
    approvePayment,
    rejectPayment,
    getPaymentSlipFileId
} from "../services/paymentService.js";

import {
    getPaymentSlipOcrResult
} from "../services/paymentSlipOcrService.js";

import {
    savePaymentSlipOcrReview,
    getPaymentSlipOcrReview
} from "../services/paymentSlipOcrReviewService.js";
// =====================================
// POST /api/payments
// =====================================

export async function createPaymentController(req, res) {
    try {
        const payment = await createPayment(req.body);

        return res.status(201).json({
            success: true,
            message: "บันทึกรายการชำระเงินแล้ว และรอการตรวจสอบ",
            data: payment
        });
    } catch (err) {
        console.error("Create Payment Error:", err);

        const clientErrors = [
            "กรุณาระบุ BillID",
            "จำนวนเงินไม่ถูกต้อง",
            "วิธีชำระเงินไม่ถูกต้อง",
            "รายการชำระเงินผ่านช่องทางนี้รองรับเฉพาะ QR",
            "ไม่พบใบแจ้งหนี้",
            "ใบแจ้งหนี้นี้ไม่สามารถรับชำระได้",
            "ใบแจ้งหนี้นี้มีรายการชำระที่กำลังดำเนินการหรือยืนยันแล้ว"
        ];

        const isClientError =
            clientErrors.includes(err.message) ||
            err.message.startsWith("ยอดชำระต้องเท่ากับยอดใบแจ้งหนี้");

        return res.status(isClientError ? 400 : 500).json({
            success: false,
            message: err.message || "เกิดข้อผิดพลาดในการบันทึกการชำระเงิน"
        });
    }
}


// =====================================
// POST /api/payments/cash
// Admin บันทึกรับชำระเงินสด
// =====================================

export async function recordCashPaymentController(req, res) {
    try {
        const adminId = req.user?.UserID;

        if (!adminId) {
            return res.status(401).json({
                success: false,
                message: "กรุณาเข้าสู่ระบบก่อนใช้งาน"
            });
        }

        const payment = await recordCashPayment(
            req.body,
            adminId
        );

        return res.status(201).json({
            success: true,
            message: "บันทึกรับเงินสดและยืนยันการชำระเรียบร้อยแล้ว",
            data: payment
        });

    } catch (error) {
        console.error("Record Cash Payment Error:", error);

        const clientErrors = [
            "กรุณาระบุ BillID ให้ถูกต้อง",
            "ไม่พบข้อมูลผู้รับชำระเงิน",
            "จำนวนเงินไม่ถูกต้อง",
            "หมายเหตุต้องไม่เกิน 255 ตัวอักษร",
            "เลขอ้างอิงธุรกรรมต้องไม่เกิน 100 ตัวอักษร",
            "ไม่พบใบแจ้งหนี้",
            "ใบแจ้งหนี้นี้ไม่อยู่ในสถานะที่สามารถรับเงินสดได้",
            "ใบแจ้งหนี้นี้มีรายการชำระเงินอยู่แล้ว ไม่สามารถรับเงินซ้ำได้"
        ];

        const isClientError =
            clientErrors.includes(error.message) ||
            error.message.startsWith("ยอดชำระต้องเท่ากับยอดใบแจ้งหนี้");

        return res.status(isClientError ? 400 : 500).json({
            success: false,
            message: isClientError
                ? error.message
                : "ไม่สามารถบันทึกรับเงินสดได้"
        });
    }
}

// =====================================
// GET /api/payments
// =====================================

export async function getPaymentList(req, res) {
    try {
        const payments = await getPayments();

        return res.json({
            success: true,
            data: payments
        });
    } catch (err) {
        console.error("Get Payments Error:", err);

        return res.status(500).json({
            success: false,
            message: "ไม่สามารถดึงรายการชำระเงินได้"
        });
    }
}


// =====================================
// GET /api/payments/bill/:billId
// =====================================

export async function getPaymentByBill(req, res) {
    try {
        const { billId } = req.params;

        if (!/^\d+$/.test(billId || "") || Number(billId) <= 0) {
            return res.status(400).json({
                success: false,
                message: "BillID ไม่ถูกต้อง"
            });
        }

        const payment = await getPaymentByBillId(billId);

        return res.json({
            success: true,
            data: payment
        });
    } catch (err) {
        console.error("Get Payment By Bill Error:", err);

        return res.status(500).json({
            success: false,
            message: "ไม่สามารถดึงข้อมูลการชำระเงินได้"
        });
    }
}


// =====================================
// PATCH /api/payments/:paymentId/verify
// Admin approves payment
// =====================================

export async function approvePaymentController(req, res) {
    try {
        const { paymentId } = req.params;
        const adminId = req.user?.UserID;

        if (!/^\d+$/.test(paymentId || "") || Number(paymentId) <= 0) {
            return res.status(400).json({
                success: false,
                message: "PaymentID ไม่ถูกต้อง"
            });
        }

        if (!adminId) {
            return res.status(401).json({
                success: false,
                message: "กรุณาเข้าสู่ระบบใหม่"
            });
        }

        const result = await approvePayment(paymentId, adminId);

        return res.json({
            success: true,
            message: "อนุมัติการชำระเงินเรียบร้อยแล้ว",
            data: result
        });
    } catch (err) {
        console.error("Approve Payment Error:", err);

        const clientErrors = [
            "ไม่พบรายการชำระเงิน",
            "รายการชำระเงินนี้ไม่อยู่ในสถานะที่อนุมัติได้",
            "ไม่พบใบแจ้งหนี้",
            "ใบแจ้งหนี้นี้ไม่สามารถอนุมัติการชำระเงินได้",
            "ยอดชำระเงินไม่ตรงกับยอดใบแจ้งหนี้",
            "PaymentID ไม่ถูกต้อง",
            "ไม่พบข้อมูลผู้ตรวจสอบ"
        ];

        const isClientError = clientErrors.includes(err.message);

        return res.status(isClientError ? 400 : 500).json({
            success: false,
            message: err.message || "ไม่สามารถอนุมัติการชำระเงินได้"
        });
    }
}


// =====================================
// PATCH /api/payments/:paymentId/reject
// Admin rejects payment
// =====================================

export async function rejectPaymentController(req, res) {
    try {
        const { paymentId } = req.params;
        const adminId = req.user?.UserID;
        const { Remark } = req.body || {};

        if (!/^\d+$/.test(paymentId || "") || Number(paymentId) <= 0) {
            return res.status(400).json({
                success: false,
                message: "PaymentID ไม่ถูกต้อง"
            });
        }

        if (!adminId) {
            return res.status(401).json({
                success: false,
                message: "กรุณาเข้าสู่ระบบใหม่"
            });
        }

        const result = await rejectPayment(
            paymentId,
            adminId,
            Remark
        );

        return res.json({
            success: true,
            message: "ปฏิเสธรายการชำระเงินเรียบร้อยแล้ว",
            data: result
        });
    } catch (err) {
        console.error("Reject Payment Error:", err);

        const clientErrors = [
            "ไม่พบรายการชำระเงิน",
            "รายการชำระเงินนี้ไม่อยู่ในสถานะที่ปฏิเสธได้",
            "ไม่พบใบแจ้งหนี้",
            "ใบแจ้งหนี้นี้ชำระเงินแล้ว ไม่สามารถปฏิเสธรายการได้",
            "PaymentID ไม่ถูกต้อง",
            "ไม่พบข้อมูลผู้ตรวจสอบ",
            "กรุณาระบุเหตุผลในการปฏิเสธ",
            "เหตุผลในการปฏิเสธต้องไม่เกิน 255 ตัวอักษร"
        ];

        const isClientError = clientErrors.includes(err.message);

        return res.status(isClientError ? 400 : 500).json({
            success: false,
            message: err.message || "ไม่สามารถปฏิเสธรายการชำระเงินได้"
        });
    }
}

 // =====================================
 // GET /api/payments/:paymentId/slip
 // Admin views payment slip
 // =====================================

export async function getPaymentSlipController(req, res) {
    try {
        const { paymentId } = req.params;

        if (!/^\d+$/.test(paymentId || "") || Number(paymentId) <= 0) {
            return res.status(400).json({
                success: false,
                message: "PaymentID ไม่ถูกต้อง"
            });
        }

        const payment = await getPaymentSlipFileId(paymentId);

        const slip = await getPaymentSlipFromGoogleDrive(
            payment.FileID
        );

        res.setHeader("Content-Type", slip.mimeType);
        res.setHeader(
            "Content-Disposition",
            `inline; filename="${encodeURIComponent(slip.fileName)}"`
        );
        res.setHeader("Cache-Control", "private, no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");

        return res.status(200).send(slip.buffer);

    } catch (err) {
        console.error("Get Payment Slip Error:", err);

        if (err.message === "PaymentID ไม่ถูกต้อง") {
            return res.status(400).json({
                success: false,
                message: err.message
            });
        }

        if (
            err.message === "ไม่พบรายการชำระเงิน" ||
            err.message === "ไม่พบไฟล์สลิปของรายการชำระเงินนี้"
        ) {   
            return res.status(404).json({
                success: false,
                message: err.message
            });
        }

        return res.status(502).json({
            success: false,
            message: "ไม่สามารถเปิดภาพสลิปจาก Google Drive ได้"
        });
    }
}
// =====================================
// GET /api/payments/:paymentId/slip-ocr
// ดึงผล OCR ที่ประมวลผลและบันทึกไว้แล้ว
// ไม่เรียก Python OCR ซ้ำ
// =====================================

export async function getPaymentSlipOcrController(req, res) {
    try {
        const { paymentId } = req.params;

        if (!/^\d+$/.test(paymentId || "") || Number(paymentId) <= 0) {
            return res.status(400).json({
                success: false,
                message: "PaymentID ไม่ถูกต้อง"
            });
        }

        const result = await getPaymentSlipOcrResult(paymentId);

        if (!result) {
            return res.status(404).json({
                success: false,
                message: "ยังไม่พบข้อมูล OCR ของรายการชำระเงินนี้",
                data: null
            });
        }

        return res.status(200).json({
            success: true,
            data: result
        });

    } catch (err) {
        console.error("Get Payment Slip OCR Error:", err);

        return res.status(500).json({
            success: false,
            message: "ไม่สามารถดึงผล OCR ได้"
        });
    }
}

// =====================================
// GET /api/payments/:paymentId/slip-ocr-review
// ดึงผลการตรวจสอบ OCR ล่าสุด
// =====================================

export async function getPaymentSlipOcrReviewController(req, res) {
    try {
        const { paymentId } = req.params;

        if (!/^\d+$/.test(paymentId || "") || Number(paymentId) <= 0) {
            return res.status(400).json({
                success: false,
                message: "PaymentID ไม่ถูกต้อง"
            });
        }

        const result = await getPaymentSlipOcrReview(paymentId);

        return res.status(200).json({
            success: true,
            data: result
        });

    } catch (err) {
        console.error("Get Payment Slip OCR Review Error:", err);

        return res.status(500).json({
            success: false,
            message: "ไม่สามารถดึงผลการตรวจสอบ OCR ได้"
        });
    }
}


// =====================================
// POST /api/payments/:paymentId/slip-ocr-review
// บันทึกผลตรวจสอบ OCR โดย Admin
// =====================================

export async function savePaymentSlipOcrReviewController(req, res) {
    try {
        const { paymentId } = req.params;
        const reviewerID = req.user?.UserID;

        const { Details, Remark } = req.body || {};

        if (!/^\d+$/.test(paymentId || "") || Number(paymentId) <= 0) {
            return res.status(400).json({
                success: false,
                message: "PaymentID ไม่ถูกต้อง"
            });
        }

        if (!reviewerID) {
            return res.status(401).json({
                success: false,
                message: "กรุณาเข้าสู่ระบบใหม่"
            });
        }

        const result = await savePaymentSlipOcrReview(
            paymentId,
            reviewerID,
            Details,
            Remark
        );

        return res.status(201).json({
            success: true,
            message: "บันทึกผลตรวจสอบ OCR เรียบร้อยแล้ว",
            data: result
        });

    } catch (err) {
        console.error("Save Payment Slip OCR Review Error:", err);

        const clientErrors = [
            "PaymentID ไม่ถูกต้อง",
            "ไม่พบรายการชำระเงิน",
            "ไม่พบข้อมูลผู้ตรวจสอบ",
            "ยังไม่พบข้อมูล OCR ของรายการชำระเงินนี้",
            "ข้อมูลตรวจสอบ OCR ไม่ครบทุกฟิลด์",
            "พบชื่อฟิลด์ที่ไม่ถูกต้อง",
            "พบฟิลด์ซ้ำในข้อมูลตรวจสอบ",
            "กรุณาระบุผลการตรวจสอบทุกฟิลด์",
            "รูปแบบค่าที่ตรวจสอบไม่ถูกต้อง"
        ];

        const isClientError =
            clientErrors.includes(err.message) ||
            err.message === "หมายเหตุต้องไม่เกิน 500 ตัวอักษร";

        return res.status(isClientError ? 400 : 500).json({
            success: false,
            message: err.message || "ไม่สามารถบันทึกผลตรวจสอบ OCR ได้"
        });
    }
}
