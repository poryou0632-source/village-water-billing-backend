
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
    requireAuth,
    requireAdmin
} from "../middleware/authMiddleware.js";

const router = Router();

// =====================================
// Billing Workspace
// GET /api/billing
// =====================================

router.get(
    "/",
    requireAuth,
    requireAdmin,
    getBillingWorkspaceData
);

// =====================================
// Export Billing PDF
// GET /api/billing/export/pdf
// เฉพาะ Admin เท่านั้น
// =====================================

router.get(
    "/export/pdf",
    requireAuth,
    requireAdmin,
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
// ต้อง Login และตรวจสอบสิทธิ์เจ้าของบิล
// =====================================

router.get(
    "/:billId",
    requireAuth,
    getBillingDetail
);

// =====================================
// Generate Bills
// POST /api/billing/generate
// เฉพาะ Admin เท่านั้น
// =====================================

router.post(
    "/generate",
    requireAuth,
    requireAdmin,
    generateBilling
);

export default router;
