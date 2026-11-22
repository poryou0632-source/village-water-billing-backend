
import express from "express";

import {
    register,
    login,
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
// เมื่ออนุมัติ Backend จะสร้างบัญชีลูกบ้านทันที
router.patch(
    "/admin/registration-requests/:requestId/review",
    requireAuth,
    requireAdmin,
    reviewRegistrationRequest
);

export default router;
