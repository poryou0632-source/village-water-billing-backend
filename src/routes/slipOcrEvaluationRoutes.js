
import express from "express";

import {
    requireAuth,
    requireAdmin
} from "../middleware/authMiddleware.js";

import {
    upload
} from "../middleware/upload.js";

import {
    evaluateSlipOCR
} from "../controllers/slipOcrEvaluationController.js";

const router = express.Router();

// ============================================================
// ADMIN ONLY - SLIP OCR EVALUATION
// POST /api/ai/slip-ocr-evaluation
// ============================================================

router.post(
    "/",
    requireAuth,
    requireAdmin,
    upload.single("image"),
    evaluateSlipOCR
);

export default router;
