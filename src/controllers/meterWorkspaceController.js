// src/controllers/meterWorkspaceController.js
import {
    generateNextMonth
} from "../services/generateMonthService.js";

import {
    getWorkspaceData
} from "../services/meterWorkspaceService.js";

const FIRST_LIVE_MONTH = "2026-10";

// =====================================
// GET Meter Workspace
// GET /api/meter-workspace?month=2026-10
// =====================================

export async function getMeterWorkspace(
    req,
    res
) {

    try {

        const month =
            req.query.month ||
            FIRST_LIVE_MONTH;

        // ตรวจรูปแบบ YYYY-MM
        if (
            !/^\d{4}-\d{2}$/.test(month)
        ) {

            return res.status(400).json({

                success: false,

                message:
                    "Invalid month format. Use YYYY-MM."

            });

        }

        const result =
            await getWorkspaceData(month);

        return res.json({

            success: true,

            currentMonth:
                month,

            months:
                result.months,

            data:
                result.readings

        });

    }

    catch (err) {

        console.error(
            "getMeterWorkspace error:",
            err
        );

        return res.status(500).json({

            success: false,

            message:
                err.message ||
                "ไม่สามารถโหลด Meter Workspace ได้"

        });

    }

}

// =====================================
// POST Generate Meter Month
// POST /api/meter-workspace/generate
// =====================================

export async function generateMeterMonth(req, res) {
    try {
        const { fromMonth, toMonth } = req.body;

        if (
            !/^\d{4}-\d{2}$/.test(fromMonth || "") ||
            !/^\d{4}-\d{2}$/.test(toMonth || "")
        ) {
            return res.status(400).json({
                success: false,
                message: "กรุณาระบุเดือนในรูปแบบ YYYY-MM"
            });
        }

        const result = await generateNextMonth(
            fromMonth,
            toMonth
        );

        return res.status(200).json({
            success: true,
            message: "สร้างรายการมิเตอร์ประจำเดือนเรียบร้อย",
            data: result
        });

    } catch (err) {
        console.error("generateMeterMonth error:", err);

        return res.status(500).json({
            success: false,
            message: err.message ||
                "ไม่สามารถสร้างรายการมิเตอร์ประจำเดือนได้"
        });
    }
}