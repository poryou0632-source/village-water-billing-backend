
import express from "express";

import {
    createLinkToken,
    getLineStatus,
    unlinkLineAccount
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


export default router;
