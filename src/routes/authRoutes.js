
// src/routes/authRoutes.js

import express from "express";
import rateLimit from "express-rate-limit";

import {
    register,
    login,
    lineLogin,
    verifyLinePasswordReset,
    confirmPasswordReset,
    getSession,
    extendSession,
    logout,
    getPendingRequests,
    reviewRegistrationRequest,
    getRegistrationRequestById
} from "../controllers/authController.js";

import {
    requireAuth,
    requireAdmin
} from "../middleware/authMiddleware.js";

const router = express.Router();

// ========================================
// PASSWORD RESET RATE LIMIT
// ========================================

// จำกัดการตรวจสอบ LINE ไม่เกิน 5 ครั้ง / 15 นาที / IP
const passwordResetVerifyLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        success: false,
        message: "มีการร้องขอมากเกินไป กรุณาลองใหม่ภายหลัง"
    }
});

// จำกัดการยืนยันรหัสผ่านใหม่ไม่เกิน 10 ครั้ง / 15 นาที / IP
const passwordResetConfirmLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        success: false,
        message: "มีการพยายามเปลี่ยนรหัสผ่านมากเกินไป กรุณาลองใหม่ภายหลัง"
    }
});

// ========================================
// AUTH HEALTH CHECK
// ========================================

router.get("/health", (req, res) => {
    res.json({
        status: "ok",
        module: "auth"
    });
});

// ========================================
// RESIDENT AUTHENTICATION
// ========================================

// สมัครสมาชิกผ่าน LINE
router.post("/register", register);

// เข้าสู่ระบบด้วย Username / Password
router.post("/login", login);

// เข้าสู่ระบบด้วย LINE
router.post("/line-login", lineLogin);

// ========================================
// RESIDENT: PASSWORD RESET
// ========================================

// ตรวจสอบตัวตนลูกบ้านผ่าน LINE ก่อนรีเซ็ตรหัสผ่าน
router.post(
    "/password-reset/verify-line",
    passwordResetVerifyLimiter,
    verifyLinePasswordReset
);

// ยืนยันการตั้งรหัสผ่านใหม่
router.post(
    "/password-reset/confirm",
    passwordResetConfirmLimiter,
    confirmPasswordReset
);

// ========================================
// SESSION MANAGEMENT
// ========================================

// ตรวจสอบสถานะ Session
router.get(
    "/session",
    requireAuth,
    getSession
);

// ต่ออายุ Session อีก 30 นาที
router.post(
    "/session/extend",
    requireAuth,
    extendSession
);

// ออกจากระบบเฉพาะอุปกรณ์ปัจจุบัน
router.post(
    "/logout",
    requireAuth,
    logout
);

// ========================================
// ADMIN: REGISTRATION MANAGEMENT
// ========================================

// ดูรายการคำขอสมัครสมาชิกที่รอตรวจสอบ
router.get(
    "/admin/registration-requests",
    requireAuth,
    requireAdmin,
    getPendingRequests
);

// ดูรายละเอียดคำขอสมัครสมาชิก
router.get(
    "/admin/registration-requests/:requestId",
    requireAuth,
    requireAdmin,
    getRegistrationRequestById
);

// อนุมัติหรือปฏิเสธคำขอสมัครสมาชิก
router.patch(
    "/admin/registration-requests/:requestId/review",
    requireAuth,
    requireAdmin,
    reviewRegistrationRequest
);

export default router;
