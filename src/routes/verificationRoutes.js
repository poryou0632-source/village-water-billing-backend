import express from "express";

import {
    getPendingVerifications,
    verifyMeterReading,
    getOcrEvaluation,
    getVerificationImage
} from "../controllers/verificationController.js";

import {
    requireAuth,
    requireRole
} from "../middleware/authMiddleware.js";

const router = express.Router();

// สิทธิ์สำหรับเจ้าหน้าที่ตรวจสอบ
const verificationRoles = [
    "MeterReader",
    "Collector",
    "Admin"
];

// =============================================
// 1. ดึงรายการ OCR ที่รอตรวจสอบ
// GET /api/verifications/pending
// =============================================
router.get(
    "/pending",
    requireAuth,
    requireRole(...verificationRoles),
    getPendingVerifications
);

// =============================================
// 2. สรุปผลประเมินประสิทธิภาพ OCR
// GET /api/verifications/evaluation
// =============================================
router.get(
    "/evaluation",
    requireAuth,
    requireRole(...verificationRoles),
    getOcrEvaluation
);

// =============================================
// 3. ดึงภาพมิเตอร์จาก Google Drive
// GET /api/verifications/:attemptId/image
// =============================================
router.get(
    "/:attemptId/image",
    requireAuth,
    requireRole(...verificationRoles),
    getVerificationImage
);

// =============================================
// 4. บันทึกค่ามิเตอร์ที่เจ้าหน้าที่ยืนยันแล้ว
// POST /api/verifications/:attemptId/verify
// =============================================
router.post(
    "/:attemptId/verify",
    requireAuth,
    requireRole(...verificationRoles),
    verifyMeterReading
);

export default router;
