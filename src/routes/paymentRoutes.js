// src/routes/paymentRoutes.js

import { Router } from "express";

import {
    createPaymentController,
    getPaymentList,
    getPaymentByBill
} from "../controllers/paymentController.js";

const router = Router();


// =====================================
// POST /api/payments
// บันทึกการชำระเงิน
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


export default router;