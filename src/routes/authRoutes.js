
import express from "express";

import {
    register,
    login,
    getPendingRequests,
    reviewRegistrationRequest,
    getRegistrationRequestById,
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

// สมัครสมาชิกผ่าน LINE
router.post("/register", register);

// เข้าสู่ระบบด้วย Username / Password
router.post("/login", login);

// Admin: ดูคำขอที่รอตรวจสอบ
router.get(
    "/admin/registration-requests",
    requireAuth,
    requireAdmin,
    getPendingRequests
);

// Admin: ดูรายละเอียดคำขอสมัครสมาชิก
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

// สร้างบัญชีลูกบ้านหลัง Admin อนุมัติ
// ตรวจสอบ LINE ID Token ภายใน Controller
router.post(
    "/registration-requests/:requestId/complete",
    completeRegistration
);

export default router;
