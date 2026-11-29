
import express from "express";

import {
    getResidentDashboard,
    getResidentBills,
    getResidentBillDetail,
    getResidentBillQRController,
    getResidentPayments,
    submitResidentPayment,
    getResidentUsage,
    getResidentUsageImageController,
    getResidentProfileController,
    updateResidentProfileController
} from "../controllers/residentController.js";

import { upload } from "../middleware/upload.js";

const router = express.Router();


// ========================================
// DASHBOARD ลูกบ้าน
// GET /api/resident/dashboard
// ========================================

router.get(
    "/dashboard",
    getResidentDashboard
);


// ========================================
// ข้อมูลบัญชีลูกบ้าน
// GET /api/resident/profile
// ========================================

router.get(
    "/profile",
    getResidentProfileController
);


// ========================================
// แก้ไขข้อมูลบัญชีลูกบ้าน
// PUT /api/resident/profile
// ========================================

router.put(
    "/profile",
    updateResidentProfileController
);


// ========================================
// รายการบิลของลูกบ้าน
// GET /api/resident/bills
// ========================================

router.get(
    "/bills",
    getResidentBills
);


// ========================================
// รายละเอียดบิล
// GET /api/resident/bills/:billId
// ========================================

router.get(
    "/bills/:billId",
    getResidentBillDetail
);


// ========================================
// สร้าง QR PromptPay สำหรับชำระค่าน้ำ
// GET /api/resident/bills/:billId/qr
//
// - ตรวจสอบว่าเป็นบิลของลูกบ้านที่ Login
// - ใช้ยอดเงินจากฐานข้อมูล
// - สร้าง QR ตามยอดเงินจริงของบิล
// ========================================

router.get(
    "/bills/:billId/qr",
    getResidentBillQRController
);


// ========================================
// ประวัติการชำระเงิน
// GET /api/resident/payments
// ========================================

router.get(
    "/payments",
    getResidentPayments
);


// ========================================
// แจ้งชำระเงินพร้อมแนบหลักฐาน
// POST /api/resident/payments
// ========================================

router.post(
    "/payments",
    upload.single("SlipImage"),
    submitResidentPayment
);


// ========================================
// ประวัติการใช้น้ำ
// GET /api/resident/usage
// ========================================

router.get(
    "/usage",
    getResidentUsage
);


// ========================================
// รูปมิเตอร์ที่เจ้าหน้าที่ตรวจสอบยืนยันแล้ว
// GET /api/resident/usage/:readingId/image
// ========================================

router.get(
    "/usage/:readingId/image",
    getResidentUsageImageController
);


export default router;
