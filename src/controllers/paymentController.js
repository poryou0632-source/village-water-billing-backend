
import {
    createPayment,
    getPaymentByBillId,
    getPayments
} from "../services/paymentService.js";

// =====================================
// POST /api/payments
// =====================================

export async function createPaymentController(req, res) {
    try {
        const payment = await createPayment(req.body);

        return res.status(201).json({
            success: true,
            message: "บันทึกรายการชำระเงินแล้ว และรอการตรวจสอบ",
            data: payment
        });
    } catch (err) {
        console.error("Create Payment Error:", err);

        // ข้อมูลที่ส่งมาไม่ถูกต้องหรือไม่ผ่านเงื่อนไข
        const clientErrors = [
            "กรุณาระบุ BillID",
            "จำนวนเงินไม่ถูกต้อง",
            "วิธีชำระเงินไม่ถูกต้อง",
            "ไม่พบใบแจ้งหนี้",
            "ใบแจ้งหนี้นี้ไม่สามารถรับชำระได้",
            "ใบแจ้งหนี้นี้มีรายการชำระที่กำลังดำเนินการหรือยืนยันแล้ว"
        ];

        const isClientError =
            clientErrors.includes(err.message) ||
            err.message.startsWith("ยอดชำระต้องเท่ากับยอดใบแจ้งหนี้");

        return res.status(isClientError ? 400 : 500).json({
            success: false,
            message: err.message || "เกิดข้อผิดพลาดในการบันทึกการชำระเงิน"
        });
    }
}

// =====================================
// GET /api/payments
// =====================================

export async function getPaymentList(req, res) {
    try {
        const payments = await getPayments();

        return res.json({
            success: true,
            data: payments
        });
    } catch (err) {
        console.error("Get Payments Error:", err);

        return res.status(500).json({
            success: false,
            message: "ไม่สามารถดึงรายการชำระเงินได้"
        });
    }
}

// =====================================
// GET /api/payments/bill/:billId
// =====================================

export async function getPaymentByBill(req, res) {
    try {
        const { billId } = req.params;

        if (!/^\d+$/.test(billId || "") || Number(billId) <= 0) {
            return res.status(400).json({
                success: false,
                message: "BillID ไม่ถูกต้อง"
            });
        }

        const payment = await getPaymentByBillId(billId);

        return res.json({
            success: true,
            data: payment
        });
    } catch (err) {
        console.error("Get Payment By Bill Error:", err);

        return res.status(500).json({
            success: false,
            message: "ไม่สามารถดึงข้อมูลการชำระเงินได้"
        });
    }
}
