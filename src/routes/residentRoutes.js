import express from "express";

import {
    getResidentDashboard,
    getResidentBills,
    getResidentBillDetail,
    getResidentPayments,
    submitResidentPayment
} from "../controllers/residentController.js";

const router = express.Router();

// Dashboard ลูกบ้าน
router.get("/dashboard", getResidentDashboard);

// รายการบิลของลูกบ้าน
router.get("/bills", getResidentBills);

// รายละเอียดบิล
router.get("/bills/:billId", getResidentBillDetail);

// ประวัติการชำระเงิน
router.get("/payments", getResidentPayments);

// แจ้งชำระเงิน
router.post("/payments", submitResidentPayment);

export default router;