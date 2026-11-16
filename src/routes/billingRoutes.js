// src/routes/billingRoutes.js

import { Router } from "express";

import {
    generateBilling,
    getBillingDetail,
    exportBilling
} from "../controllers/billingController.js";

import {
    getBillingWorkspaceData
} from "../controllers/billingWorkspaceController.js";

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
// Billing Detail
// GET /api/billing/:billId
// =====================================

router.get(
    "/:billId",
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