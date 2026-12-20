// src/routes/billingRoutes.js

import { Router } from "express";

import {
    generateBilling,
    getBillingDetail,
    getPublicBillingDetail,
    exportBilling
} from "../controllers/billingController.js";

import {
    getBillingWorkspaceData
} from "../controllers/billingWorkspaceController.js";

import {
    requireAuth
} from "../middleware/authMiddleware.js";

const router = Router();

// =====================================
// Billing Workspace
// GET /api/billing
// =====================================

router.get(
    "/",
    getBillingWorkspaceData
);

// =====================================
// Export Billing PDF
// GET /api/billing/export/pdf
// =====================================

router.get(
    "/export/pdf",
    exportBilling
);

// =====================================
// Public Billing Detail
// GET /api/billing/public/:token
// เปิดบิลผ่าน QR Code โดยไม่ต้อง Login
// =====================================

router.get(
    "/public/:token",
    getPublicBillingDetail
);

// =====================================
// Billing Detail
// GET /api/billing/:billId
// ตรวจสอบ JWT, Session และเจ้าของบิล
// =====================================

router.get(
    "/:billId",
    requireAuth,
    getBillingDetail
);

// =====================================
// Generate Bills
// POST /api/billing/generate
// =====================================

router.post(
    "/generate",
    generateBilling
);

export default router;