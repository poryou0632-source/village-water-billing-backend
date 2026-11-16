// src/services/billingWorkspaceService.js

import { pool } from "../config/db.js";

export async function getBillingWorkspace(month) {

    // =====================================
    // Load Bills
    // =====================================

    const [rows] =
        await pool.query(

            `
            SELECT

                b.BillID,
                b.CustomerID,

                c.CustomerCode,
                c.CustomerName,
                c.HouseNo,

                b.BillMonth,
                b.UsageUnit,
                b.WaterCharge,
                b.TotalAmount,
                b.DueDate,
                b.Status

            FROM bills b

            INNER JOIN customers c

                ON b.CustomerID = c.CustomerID

            WHERE DATE_FORMAT(
                b.BillMonth,
                '%Y-%m'
            ) = ?

            ORDER BY
                c.CustomerCode
            `,

            [month]

        );

    // =====================================
    // Available Months
    // =====================================

    const [monthRows] =
        await pool.query(

            `
            SELECT

                DATE_FORMAT(
                    BillMonth,
                    '%Y-%m'
                ) AS Month

            FROM bills

            GROUP BY

                DATE_FORMAT(
                    BillMonth,
                    '%Y-%m'
                )

            ORDER BY Month DESC
            `
        );

    return {

        months:

            monthRows.map(

                r => r.Month

            ),

        bills: rows

    };

}