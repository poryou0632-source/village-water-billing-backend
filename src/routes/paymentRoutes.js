
import { Router } from "express";

import {
    createPaymentController,
    recordCashPaymentController,
    getPaymentList,
    getPaymentByBill,
    approvePaymentController,
    rejectPaymentController,
    getPaymentSlipController,
    getPaymentSlipOcrController,
    getPaymentSlipOcrReviewController,
    savePaymentSlipOcrReviewController
} from "../controllers/paymentController.js";

import {
    requireAuth,
    requireAdmin
} from "../middleware/authMiddleware.js";

const router = Router();


// =====================================
// POST /api/payments/cash
// Admin บันทึกรับเงินสดและยืนยันการชำระทันที
// =====================================

router.post(
    "/cash",
    requireAuth,
    requireAdmin,
    recordCashPaymentController
);


// =====================================
// POST /api/payments
// บันทึกรายการชำระเงิน (จำกัดเฉพาะ Admin)
// =====================================

router.post(
    "/",
    requireAuth,
    requireAdmin,
    createPaymentController
);


// =====================================
// GET /api/payments
// ดึงรายการชำระเงินทั้งหมด
// =====================================

router.get(
    "/",
    getPaymentList
);


// =====================================
// GET /api/payments/bill/:billId
// ดึงรายการชำระเงินตาม BillID
// =====================================

router.get(
    "/bill/:billId",
    getPaymentByBill
);


// =====================================
// PATCH /api/payments/:paymentId/verify
// Admin อนุมัติการชำระเงินผ่าน QR
// =====================================

router.patch(
    "/:paymentId/verify",
    requireAuth,
    requireAdmin,
    approvePaymentController
);


// =====================================
// PATCH /api/payments/:paymentId/reject
// Admin ปฏิเสธการชำระเงินผ่าน QR
// =====================================

router.patch(
    "/:paymentId/reject",
    requireAuth,
    requireAdmin,
    rejectPaymentController
);


// =====================================
// GET /api/payments/:paymentId/slip
// Admin ดูภาพสลิปจาก Google Drive
// =====================================

router.get(
    "/:paymentId/slip",
    requireAuth,
    requireAdmin,
    getPaymentSlipController
);


// =====================================
// GET /api/payments/:paymentId/slip-ocr
// Admin ดึงผล OCR ที่บันทึกไว้ใน TiDB
// ไม่เรียก Python OCR ซ้ำ
// =====================================

router.get(
    "/:paymentId/slip-ocr",
    requireAuth,
    requireAdmin,
    getPaymentSlipOcrController
);


// =====================================
// GET /api/payments/:paymentId/slip-ocr-review
// ดึงผลตรวจสอบ OCR ล่าสุด
// =====================================

router.get(
    "/:paymentId/slip-ocr-review",
    requireAuth,
    requireAdmin,
    getPaymentSlipOcrReviewController
);


// =====================================
// POST /api/payments/:paymentId/slip-ocr-review
// บันทึกผลตรวจสอบ OCR โดย Admin
// =====================================

router.post(
    "/:paymentId/slip-ocr-review",
    requireAuth,
    requireAdmin,
    savePaymentSlipOcrReviewController
);


export default router;
