
import { Router } from "express";

console.log("✅ meterRoutes Loaded");

import {
    getAllMeterReadings,
    getMeterReadingById,
    getMeterReadingHistoryByMeterId,
    createMeterReading,
    createMeterReadingDraft,
    updateMeterReading,
    deleteMeterReading
} from "../controllers/meterController.js";

const router = Router();

// =====================================================
// GET /api/meter-readings
// ดึงข้อมูล Meter Reading ทั้งหมด
// =====================================================

router.get(
    "/",
    getAllMeterReadings
);


// =====================================================
// GET /api/meter-readings/history/:meterId
// ดึงประวัติการอ่านมิเตอร์ทั้งหมดตาม MeterID
// ต้องอยู่ก่อน /:id
// =====================================================

router.get(
    "/history/:meterId",
    getMeterReadingHistoryByMeterId
);


// =====================================================
// GET /api/meter-readings/:id
// ดึงข้อมูล Meter Reading ตาม ReadingID
// =====================================================

router.get(
    "/:id",
    getMeterReadingById
);


// =====================================================
// POST /api/meter-readings/draft
// สร้าง ReadingID ก่อนเริ่ม OCR
// =====================================================

router.post(
    "/draft",
    createMeterReadingDraft
);


// =====================================================
// POST /api/meter-readings
// สร้าง Meter Reading จริง เมื่อมี CurrentReading แล้ว
// =====================================================

router.post(
    "/",
    createMeterReading
);


// =====================================================
// PUT /api/meter-readings/:id
// แก้ไข CurrentReading
// =====================================================

router.put(
    "/:id",
    updateMeterReading
);


// =====================================================
// DELETE /api/meter-readings/:id
// ลบ Meter Reading ตาม ReadingID
// =====================================================

router.delete(
    "/:id",
    deleteMeterReading
);


export default router;
