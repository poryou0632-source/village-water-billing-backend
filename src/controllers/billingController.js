// src/controllers/billingController.js

import {
    generateBills,
    getBillDetail,
    exportBillingPDF
} from "../services/billingService.js";

// =====================================
// POST /api/billing/generate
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

        const result =
            await generateBills(month);

        res.json({

            success: true,

            message:

                `สร้างใบแจ้งหนี้ ${result.created} รายการเรียบร้อยแล้ว`,

            data: result

        });

    }

    catch (err) {

        console.error(err);

        res.status(500).json({

            success: false,

            message: err.message

        });

    }

}

// =====================================
// GET /api/billing/:billId
// =====================================

export async function getBillingDetail(req, res) {

    try {

        const { billId } = req.params;

        const bill =
            await getBillDetail(billId);

        res.json({

            success: true,

            data: bill

        });

    }

    catch (err) {

        console.error(err);

        res.status(500).json({

            success: false,

            message: err.message

        });

    }

}

// =====================================
// GET /api/billing/export/pdf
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

        await exportBillingPDF(

            month,

            res

        );

    }

    catch (err) {

        console.error(err);

        res.status(500).json({

            success: false,

            message: err.message

        });

    }

}