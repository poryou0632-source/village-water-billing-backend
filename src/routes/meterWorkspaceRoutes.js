// src/routes/meterWorkspaceRoutes.js

import { Router } from "express";

import {
    getMeterWorkspace
} from "../controllers/meterWorkspaceController.js";

const router = Router();

// =====================================
// Meter Workspace
// =====================================

// GET /api/meter-workspace
// GET /api/meter-workspace?month=2026-10

router.get(
    "/",
    getMeterWorkspace
);

export default router;