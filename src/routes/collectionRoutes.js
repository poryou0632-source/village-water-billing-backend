
import { Router } from "express";
import {
  createPaymentController,
  getPaymentList,
  getPaymentByBill,
} from "../controllers/paymentController.js";

const router = Router();

// ดึงรายการชำระเงินทั้งหมด
router.get("/", getPaymentList);

// ดึงข้อมูลการชำระเงินตาม BillID
router.get("/bill/:billId", getPaymentByBill);

// บันทึกรายการชำระเงิน
router.post("/", createPaymentController);

export default router;
