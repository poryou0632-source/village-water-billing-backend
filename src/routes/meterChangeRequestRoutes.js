
import { Router } from "express";

import {
    createMeterChangeRequest,
    listMeterChangeRequests,
    reviewMeterChangeRequest,
    submitMeterChangeDetails
} from "../controllers/meterChangeRequestController.js";

const router = Router();

// =============================================
// METER CHANGE REQUEST ROUTES
// Base path: /api/meter-change-requests
// =============================================

// GET: ดูรายการคำร้องเปลี่ยนมิเตอร์
// GET /api/meter-change-requests
// GET /api/meter-change-requests?status=Pending
// GET /api/meter-change-requests?status=NeedMoreInfo
// GET /api/meter-change-requests?status=Approved
// GET /api/meter-change-requests?status=Rejected
// GET /api/meter-change-requests?status=all

router.get("/", listMeterChangeRequests);


// =============================================
// POST: ส่งคำร้องเปลี่ยนมิเตอร์
// =============================================
// POST /api/meter-change-requests

router.post("/", createMeterChangeRequest);


// =============================================
// PATCH: ส่งข้อมูลเพิ่มเติมเกี่ยวกับการเปลี่ยนมิเตอร์
// =============================================
// PATCH /api/meter-change-requests/:id/details

router.patch("/:id/details", submitMeterChangeDetails);


// =============================================
// PATCH: เจ้าหน้าที่พิจารณาคำร้อง
// =============================================
// PATCH /api/meter-change-requests/:id/review
//
// Decision:
// - NeedMoreInfo
// - Approved
// - Rejected

router.patch("/:id/review", reviewMeterChangeRequest);


export default router;
