import {
    getResidentDashboardData,
    getResidentBills as fetchResidentBills,
    getResidentBillDetail as fetchResidentBillDetail,
    getResidentPaymentHistory,
    createResidentPayment
} from "../services/residentService.js";

// ========================================
// HELPER
// ========================================

function getCustomerID(req) {
    const customerID = Number(req.user?.CustomerID);

    if (
        !Number.isInteger(customerID) ||
        customerID <= 0
    ) {
        return null;
    }

    return customerID;
}

// ========================================
// GET /api/resident/dashboard
// ========================================

export async function getResidentDashboard(req, res, next) {
    try {
        const customerID = getCustomerID(req);

        if (!customerID) {
            return res.status(403).json({
                message: "บัญชีนี้ยังไม่ได้เชื่อมโยงกับข้อมูลผู้ใช้น้ำ"
            });
        }

        const data = await getResidentDashboardData(
            customerID
        );

        res.json({
            success: true,
            data
        });

    } catch (err) {
        next(err);
    }
}

// ========================================
// GET /api/resident/bills
// ========================================

export async function getResidentBills(req, res, next) {
    try {
        const customerID = getCustomerID(req);

        if (!customerID) {
            return res.status(403).json({
                message: "ไม่พบข้อมูลผู้ใช้น้ำของบัญชีนี้"
            });
        }

        const bills = await fetchResidentBills(
            customerID
        );

        res.json({
            success: true,
            count: bills.length,
            data: bills
        });

    } catch (err) {
        next(err);
    }
}

// ========================================
// GET /api/resident/bills/:billId
// ========================================

export async function getResidentBillDetail(
    req,
    res,
    next
) {
    try {
        const customerID = getCustomerID(req);
        const billID = Number(req.params.billId);

        if (!customerID) {
            return res.status(403).json({
                message: "ไม่พบข้อมูลผู้ใช้น้ำของบัญชีนี้"
            });
        }

        if (
            !Number.isInteger(billID) ||
            billID <= 0
        ) {
            return res.status(400).json({
                message: "รหัสบิลไม่ถูกต้อง"
            });
        }

        const bill = await fetchResidentBillDetail(
            customerID,
            billID
        );

        if (!bill) {
            return res.status(404).json({
                message: "ไม่พบใบแจ้งหนี้นี้"
            });
        }

        res.json({
            success: true,
            data: bill
        });

    } catch (err) {
        next(err);
    }
}

// ========================================
// GET /api/resident/payments
// ========================================

export async function getResidentPayments(
    req,
    res,
    next
) {
    try {
        const customerID = getCustomerID(req);

        if (!customerID) {
            return res.status(403).json({
                message: "ไม่พบข้อมูลผู้ใช้น้ำของบัญชีนี้"
            });
        }

        const payments = await getResidentPaymentHistory(
            customerID
        );

        res.json({
            success: true,
            count: payments.length,
            data: payments
        });

    } catch (err) {
        next(err);
    }
}

// ========================================
// POST /api/resident/payments
// ========================================

export async function submitResidentPayment(
    req,
    res,
    next
) {
    try {
        const customerID = getCustomerID(req);

        if (!customerID) {
            return res.status(403).json({
                message: "ไม่พบข้อมูลผู้ใช้น้ำของบัญชีนี้"
            });
        }

        const result = await createResidentPayment(
            customerID,
            req.body
        );

        res.status(201).json({
            success: true,
            message: result.Message,
            data: result
        });

    } catch (err) {
        // ข้อผิดพลาดจากการตรวจสอบข้อมูล
        const clientErrors = [
            "รหัสบิลไม่ถูกต้อง",
            "จำนวนเงินไม่ถูกต้อง",
            "กรุณาแนบหลักฐานการชำระเงิน",
            "ไม่พบบิลนี้ หรือคุณไม่มีสิทธิ์เข้าถึงบิล",
            "บิลนี้ไม่อยู่ในสถานะที่สามารถแจ้งชำระเงินได้",
            "จำนวนเงินที่แจ้งชำระไม่ตรงกับยอดในใบแจ้งหนี้",
            "บิลนี้มีรายการชำระเงินอยู่แล้ว"
        ];

        if (clientErrors.includes(err.message)) {
            return res.status(400).json({
                success: false,
                message: err.message
            });
        }

        next(err);
    }
}