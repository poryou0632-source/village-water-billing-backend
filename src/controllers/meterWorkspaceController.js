// src/controllers/meterWorkspaceController.js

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