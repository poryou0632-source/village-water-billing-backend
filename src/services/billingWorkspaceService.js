
import { pool } from "../config/db.js";

export async function getBillingWorkspace(month) {

    // =====================================
    // Load Bills by BillingMonth
    // =====================================

    const monthStart = `${month}-01`;

    const [rows] = await pool.query(
        `
        SELECT
            b.BillID,
            b.CustomerID,

            c.CustomerCode,
            c.CustomerName,
            c.HouseNo,

            -- เดือนที่เรียกเก็บ ยึด BillingMonth
            DATE_FORMAT(
                b.BillingMonth,
                '%Y-%m-%d'
            ) AS BillingMonth,

            b.UsageUnit,

            b.Amount AS WaterCharge,
            b.Amount AS TotalAmount,

            b.DueDate,
            b.Status

        FROM bills b

        INNER JOIN customers c
            ON b.CustomerID = c.CustomerID

        WHERE b.BillingMonth >= ?
          AND b.BillingMonth < DATE_ADD(
              ?,
              INTERVAL 1 MONTH
          )

        ORDER BY c.CustomerCode
        `,
        [monthStart, monthStart]
    );

    // =====================================
    // Available Billing Months
    // =====================================

    const [monthRows] = await pool.query(
        `
        SELECT
            DATE_FORMAT(
                BillingMonth,
                '%Y-%m'
            ) AS Month

        FROM bills

        GROUP BY
            DATE_FORMAT(
                BillingMonth,
                '%Y-%m'
            )

        ORDER BY Month DESC
        `
    );

    // =====================================
    // Return Data
    // =====================================

    return {
        months: monthRows.map(r => r.Month),
        bills: rows
    };
}
