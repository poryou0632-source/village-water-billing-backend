import express from "express";

import {
    getResidentDashboard,
    getResidentBills,
    getResidentBillDetail,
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
// ========================================

router.get(
    "/bills",
    getResidentBills
);


// ========================================
// รายละเอียดบิล
// ========================================

router.get(
    "/bills/:billId",
    getResidentBillDetail
);


// ========================================
// ประวัติการชำระเงิน
// ========================================

router.get(
    "/payments",
    getResidentPayments
);


// ========================================
// แจ้งชำระเงินพร้อมแนบหลักฐาน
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