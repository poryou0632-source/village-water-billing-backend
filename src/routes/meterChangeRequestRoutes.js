import { Router } from "express";
import {
    createMeterChangeRequest,
    listMeterChangeRequests,
    reviewMeterChangeRequest
} from "../controllers/meterChangeRequestController.js";

const router = Router();

router.get("/", listMeterChangeRequests);
router.post("/", createMeterChangeRequest);
router.patch("/:id/review", reviewMeterChangeRequest);

export default router;