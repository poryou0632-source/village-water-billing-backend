import express from "express";

import {
    detectMeterReading,
    getMeterOCRQuota
} from "../controllers/aiController.js";

import { upload } from "../middleware/upload.js";

const router = express.Router();

// ตรวจสอบโควตา OCR
router.get(
    "/read-meter/:readingId/quota",
    getMeterOCRQuota
);

// เรียกใช้งาน OCR (คง Endpoint เดิม)
router.post(
    "/read-meter",
    upload.single("image"),
    detectMeterReading
);

export default router;