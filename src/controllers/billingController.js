
import {
    generateBills,
    getBillDetail,
    getPublicBillDetail,
    exportBillingPDF
} from "../services/billingService.js";

// =====================================
// POST /api/billing/generate
// สร้างใบแจ้งหนี้
// =====================================

export async function generateBilling(req, res) {
    try {
        const { month } = req.body;

        if (!month) {
            return res.status(400).json({
                success: false,
                message: "กรุณาระบุเดือน"
            });
        }

        const result = await generateBills(month);

        return res.json({
            success: true,
            message: `สร้างใบแจ้งหนี้ ${result.created} รายการเรียบร้อยแล้ว`,
            data: result
        });

    } catch (err) {
        console.error("Generate billing error:", err);

        return res.status(500).json({
            success: false,
            message: err.message || "ไม่สามารถสร้างใบแจ้งหนี้ได้"
        });
    }
}

// =====================================
// ตรวจสอบสิทธิ์ลูกบ้าน
// =====================================

function getResidentCustomerId(req) {
    const customerId = req.user?.CustomerID;

    if (
        req.user?.Role !== "Resident" ||
        customerId === null ||
        customerId === undefined ||
        !/^\d+$/.test(String(customerId))
    ) {
        return null;
    }

    return customerId;
}

// =====================================
// GET /api/billing/:billId
// ดูรายละเอียดบิลสำหรับลูกบ้านที่ Login
// =====================================

export async function getBillingDetail(req, res) {
    try {
        const { billId } = req.params;

        if (!/^\d+$/.test(String(billId))) {
            return res.status(400).json({
                success: false,
                message: "รหัสใบแจ้งหนี้ไม่ถูกต้อง"
            });
        }

        const customerId = getResidentCustomerId(req);

        if (customerId === null) {
            return res.status(403).json({
                success: false,
                message: "ไม่มีสิทธิ์เข้าถึงบิลนี้"
            });
        }

        const bill = await getBillDetail(
            billId,
            customerId
        );

        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "ไม่พบใบแจ้งหนี้หรือไม่มีสิทธิ์เข้าถึงบิลนี้"
            });
        }

        return res.status(200).json({
            success: true,
            data: bill
        });

    } catch (err) {
        console.error("Get billing detail error:", err);

        return res.status(500).json({
            success: false,
            message: "ไม่สามารถเรียกดูรายละเอียดบิลได้"
        });
    }
}

// =====================================
// GET /api/billing/public/:token
// ดูบิลผ่าน QR Code
// ต้อง Login และเป็นเจ้าของบิลเท่านั้น
// =====================================

export async function getPublicBillingDetail(req, res) {
    try {
        const { token } = req.params;

        // 1. ตรวจสอบรูปแบบ Token
        if (
            typeof token !== "string" ||
            !/^[a-f0-9]{64}$/i.test(token)
        ) {
            return res.status(400).json({
                success: false,
                message: "ลิงก์ใบแจ้งหนี้ไม่ถูกต้อง"
            });
        }

        // 2. ตรวจสอบบัญชีลูกบ้านที่ Login
        const customerId = getResidentCustomerId(req);

        if (customerId === null) {
            return res.status(403).json({
                success: false,
                message: "บัญชีนี้ไม่มีสิทธิ์เข้าถึงใบแจ้งค่าน้ำ"
            });
        }

        // 3. ค้นหาบิลโดยตรวจสอบ Token และ CustomerID
        const bill = await getPublicBillDetail(
            token,
            customerId
        );

        // ใช้ข้อความเดียวกันทั้งกรณี Token ไม่มีอยู่
        // และกรณีบิลเป็นของลูกบ้านคนอื่น
        if (!bill) {
            return res.status(404).json({
                success: false,
                message: "ไม่พบใบแจ้งหนี้หรือไม่มีสิทธิ์เข้าถึงบิลนี้"
            });
        }

        return res.status(200).json({
            success: true,
            data: bill
        });

    } catch (err) {
        console.error(
            "Get resident public billing detail error:",
            err
        );

        return res.status(500).json({
            success: false,
            message: "ไม่สามารถโหลดรายละเอียดใบแจ้งหนี้ได้"
        });
    }
}

// =====================================
// GET /api/billing/export/pdf
// Export ใบแจ้งหนี้ PDF
// =====================================

export async function exportBilling(req, res) {
    try {
        const { month } = req.query;

        if (!month) {
            return res.status(400).json({
                success: false,
                message: "กรุณาระบุเดือน"
            });
        }

        await exportBillingPDF(month, res);

    } catch (err) {
        console.error("Export billing PDF error:", err);

        if (!res.headersSent) {
            return res.status(500).json({
                success: false,
                message: err.message || "ไม่สามารถ Export PDF ได้"
            });
        }
    }
}
