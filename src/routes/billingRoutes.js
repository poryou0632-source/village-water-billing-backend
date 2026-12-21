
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
// Protected Billing Detail via QR Token
// GET /api/billing/public/:token
// ต้อง Login และตรวจสอบเจ้าของบิล
// =====================================

router.get(
    "/public/:token",
    requireAuth,
    getPublicBillingDetail
);

// =====================================
// Resident Billing Detail
// GET /api/billing/:billId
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
