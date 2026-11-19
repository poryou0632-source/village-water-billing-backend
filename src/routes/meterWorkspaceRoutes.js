// src/routes/meterWorkspaceRoutes.js

import { Router } from "express";

import {
    getMeterWorkspace,
    generateMeterMonth
} from "../controllers/meterWorkspaceController.js";

const router = Router();

// =====================================
// Meter Workspace
// =====================================

// GET /api/meter-workspace
router.get(
    "/",
    getMeterWorkspace
);

// POST /api/meter-workspace/generate
router.post(
    "/generate",
    generateMeterMonth
);

export default router;