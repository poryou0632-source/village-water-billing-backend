
import { Router } from "express";

import {
    createPaymentController,
    getPaymentList,
    getPaymentByBill,
    approvePaymentController,
    rejectPaymentController,
    getPaymentSlipController
} from "../controllers/paymentController.js";

import {
    requireAuth,
    requireAdmin
} from "../middleware/authMiddleware.js";

const router = Router();


// =====================================
// POST /api/payments
// บันทึกการชำระเงิน
// คงการทำงานเดิมไว้
// =====================================

router.post(
    "/",
    createPaymentController
);


// =====================================
// GET /api/payments
// รายการชำระเงินทั้งหมด
// =====================================

router.get(
    "/",
    getPaymentList
);


// =====================================
// GET /api/payments/bill/:billId
// การชำระเงินของใบแจ้งหนี้
// =====================================

router.get(
    "/bill/:billId",
    getPaymentByBill
);


// =====================================
// PATCH /api/payments/:paymentId/verify
// Admin อนุมัติการชำระเงิน
// =====================================

router.patch(
    "/:paymentId/verify",
    requireAuth,
    requireAdmin,
    approvePaymentController
);


// =====================================
// PATCH /api/payments/:paymentId/reject
// Admin ปฏิเสธการชำระเงิน
// =====================================

router.patch(
    "/:paymentId/reject",
    requireAuth,
    requireAdmin,
    rejectPaymentController
);

// =====================================
// GET /api/payments/:paymentId/slip
// Admin views payment slip
// =====================================

router.get(
    "/:paymentId/slip",
    requireAuth,
    requireAdmin,
    getPaymentSlipController
);

export default router;
