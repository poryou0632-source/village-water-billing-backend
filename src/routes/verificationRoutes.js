
import express from "express";

import {
    getPendingVerifications,
    verifyMeterReading,
    getOcrEvaluation,
    getVerificationImage,
    getGroundTruthImages,
    saveGroundTruth
} from "../controllers/verificationController.js";

import {
    requireAuth,
    requireRole
} from "../middleware/authMiddleware.js";

const router = express.Router();


// =============================================
// กำหนดสิทธิ์การใช้งาน
// =============================================

// เจ้าหน้าที่ที่สามารถใช้งานระบบตรวจสอบ OCR เดิม
const verificationRoles = [
    "MeterReader",
    "Collector",
    "Admin"
];


// =============================================
// 1. ระบบ Ground Truth สำหรับ Admin
// =============================================

// GET /api/verifications/ground-truth
// ดึงภาพทั้งหมดที่มี GoogleDriveFileID
// ใช้สำหรับ Admin ตรวจสอบภาพและบันทึก Ground Truth

router.get(
    "/ground-truth",
    requireAuth,
    requireRole("Admin"),
    getGroundTruthImages
);


// POST /api/verifications/:attemptId/ground-truth
// บันทึกค่ามิเตอร์จริงที่ Admin อ่านจากภาพ
// ไม่แก้ไข VerifiedValue หรือสถานะการตรวจสอบเดิม

router.post(
    "/:attemptId/ground-truth",
    requireAuth,
    requireRole("Admin"),
    saveGroundTruth
);


// =============================================
// 2. ระบบตรวจสอบ OCR เดิม
// =============================================

// GET /api/verifications/pending
// ดึงรายการ OCR ที่รอเจ้าหน้าที่ตรวจสอบ

router.get(
    "/pending",
    requireAuth,
    requireRole(...verificationRoles),
    getPendingVerifications
);


// GET /api/verifications/evaluation
// ดึงผลประเมินประสิทธิภาพ OCR
// ใช้ GroundTruthValue เป็นค่าอ้างอิง

router.get(
    "/evaluation",
    requireAuth,
    requireRole(...verificationRoles),
    getOcrEvaluation
);


// =============================================
// 3. ระบบโหลดภาพมิเตอร์
// =============================================

// GET /api/verifications/:attemptId/image
// โหลดภาพจาก Google Drive ผ่าน Backend
// จำกัดสิทธิ์เฉพาะเจ้าหน้าที่ที่ได้รับอนุญาต

router.get(
    "/:attemptId/image",
    requireAuth,
    requireRole(...verificationRoles),
    getVerificationImage
);


// =============================================
// 4. ระบบยืนยันค่ามิเตอร์เดิม
// =============================================

// POST /api/verifications/:attemptId/verify
// บันทึก VerifiedValue และเลือกภาพหลัก
// คงกระบวนการเดิมไว้ ไม่เกี่ยวข้องกับ Ground Truth

router.post(
    "/:attemptId/verify",
    requireAuth,
    requireRole(...verificationRoles),
    verifyMeterReading
);


// =============================================
// EXPORT ROUTER
// =============================================

export default router;
