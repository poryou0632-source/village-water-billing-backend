
import express from "express";

import {
    createLinkToken,
    getLineStatus,
    unlinkLineAccount,
    createAdminPairingToken
} from "../controllers/lineController.js";

import {
    requireAuth,
    requireRole
} from "../middleware/authMiddleware.js";

const router = express.Router();


// ========================================
// LINE ACCOUNT LINKING
// เฉพาะลูกบ้านที่ Login แล้ว
// ========================================

// สร้างรหัสเชื่อมต่อ LINE
// POST /api/line/link-token

router.post(
    "/link-token",
    requireAuth,
    requireRole("Resident"),
    createLinkToken
);


// ตรวจสอบสถานะการเชื่อมต่อ LINE
// GET /api/line/status

router.get(
    "/status",
    requireAuth,
    requireRole("Resident"),
    getLineStatus
);


// ยกเลิกการเชื่อมต่อ LINE
// DELETE /api/line/unlink

router.delete(
    "/unlink",
    requireAuth,
    requireRole("Resident"),
    unlinkLineAccount
);


// ========================================
// ADMIN LINE PAIRING
// เฉพาะ Admin ที่ Login แล้ว
// ========================================

// สร้าง Pairing Code สำหรับเชื่อม LINE OA
// POST /api/line/admin/pairing-token

router.post(
    "/admin/pairing-token",
    requireAuth,
    requireRole("Admin"),
    createAdminPairingToken
);


export default router;
