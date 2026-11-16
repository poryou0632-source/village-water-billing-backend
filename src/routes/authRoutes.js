
import express from "express";

import {
    register,
    login,
    getPendingRequests,
    reviewRegistrationRequest,
    getRegistrationRequestById,
    sendRegistrationOTP,
    verifyRegistrationOTP,
    completeRegistration
} from "../controllers/authController.js";

import {
    requireAuth,
    requireAdmin
} from "../middleware/authMiddleware.js";

const router = express.Router();

// ทดสอบ Authentication API
router.get("/health", (req, res) => {
    res.json({
        status: "ok",
        module: "auth"
    });
});

// สมัครสมาชิก
router.post("/register", register);

// เข้าสู่ระบบ
router.post("/login", login);

// Admin: ดูคำขอที่รอตรวจสอบ
router.get(
    "/admin/registration-requests",
    requireAuth,
    requireAdmin,
    getPendingRequests
);

// Admin: ดูรายละเอียดคำขอสมัครสมาชิก 1 รายการ
router.get(
    "/admin/registration-requests/:requestId",
    requireAuth,
    requireAdmin,
    getRegistrationRequestById
);

// Admin: อนุมัติหรือปฏิเสธคำขอ
router.patch(
    "/admin/registration-requests/:requestId/review",
    requireAuth,
    requireAdmin,
    reviewRegistrationRequest
);

// ==========================================
// ยืนยันเบอร์โทรศัพท์ด้วย OTP
// ==========================================

// ส่ง OTP
router.post(
    "/registration-requests/:requestId/send-otp",
    sendRegistrationOTP
);

// ตรวจสอบ OTP
router.post(
    "/registration-requests/:requestId/verify-otp",
    verifyRegistrationOTP
);

// ==========================================
// สร้างบัญชีลูกบ้านหลังผ่านเงื่อนไข
// ==========================================
router.post(
    "/registration-requests/:requestId/complete",
    completeRegistration
);

export default router;
