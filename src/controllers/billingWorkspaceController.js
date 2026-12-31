
import { pool } from "../config/db.js";

// =====================================
// GET Billing Workspace
// GET /api/billing
// =====================================

export async function getBillingWorkspaceData(req, res) {
    try {

        // =====================================
        // 1. Available Billing Months
        // =====================================

        const [monthRows] = await pool.query(`
            SELECT DISTINCT
                DATE_FORMAT(
                    BillingMonth,
                    '%Y-%m'
                ) AS Month

            FROM bills

            WHERE BillingMonth IS NOT NULL

            ORDER BY Month DESC
        `);

        // =====================================
        // 2. Select Billing Month
        // =====================================

        const requestedMonth = req.query.month || null;

        const selectedMonth =
            requestedMonth ||
            monthRows[0]?.Month ||
            "";

        // ตรวจสอบรูปแบบเดือน
        if (
            selectedMonth &&
            !/^\d{4}-(0[1-9]|1[0-2])$/.test(selectedMonth)
        ) {
            return res.status(400).json({
                success: false,
                message: "รูปแบบเดือนที่เลือกไม่ถูกต้อง"
            });
        }

        // =====================================
        // 3. Query Billing Workspace
        // แสดงประวัติทุกสถานะ รวม NoCharge
        // =====================================

        let rows = [];

        if (selectedMonth) {

            const query = `
                SELECT
                    b.BillID,
                    b.CustomerID,
                    b.ReadingID,
                    b.BillingMonth,

                    b.UsageUnit,
                    b.Amount,

                    b.IssueDate,
                    b.DueDate,

                    CASE
                        WHEN b.Status = 'NoCharge'
                             OR b.Amount = 0
                            THEN 'NoCharge'

                        WHEN b.Status = 'Paid'
                            THEN 'Paid'

                        WHEN b.Status = 'PendingVerification'
                            THEN 'PendingVerification'

                        WHEN b.Status = 'Unpaid'
                             AND DATE(b.DueDate) < CURDATE()
                            THEN 'Overdue'

                        WHEN b.Status = 'Unpaid'
                            THEN 'Unpaid'

                        ELSE b.Status
                    END AS EffectiveStatus,

                    b.CreatedAt,
                    b.UpdatedAt,

                    c.CustomerCode,
                    c.CustomerName,
                    c.HouseNo,
                    c.Phone,

                    p.PaymentID,
                    p.PaymentMethod,
                    p.PaymentDate,
                    p.PaymentStatus

                FROM bills b

                INNER JOIN customers c
                    ON c.CustomerID = b.CustomerID

                LEFT JOIN (
                    SELECT
                        ranked.PaymentID,
                        ranked.BillID,
                        ranked.PaymentMethod,
                        ranked.PaymentDate,
                        ranked.Status AS PaymentStatus

                    FROM (
                        SELECT
                            p1.*,

                            ROW_NUMBER() OVER (
                                PARTITION BY p1.BillID
                                ORDER BY
                                    p1.PaymentDate DESC,
                                    p1.PaymentID DESC
                            ) AS rn

                        FROM payments p1

                    ) ranked

                    WHERE ranked.rn = 1

                ) p
                    ON p.BillID = b.BillID

                WHERE b.BillingMonth >= ?
                  AND b.BillingMonth < DATE_ADD(
                      ?,
                      INTERVAL 1 MONTH
                  )

                ORDER BY
                    b.BillingMonth DESC,
                    c.CustomerCode ASC
            `;

            const monthStart = `${selectedMonth}-01`;

            const [result] = await pool.query(
                query,
                [monthStart, monthStart]
            );

            rows = result;
        }

        // =====================================
        // 4. Summary
        // คำนวณเฉพาะเดือนที่เลือก
        // =====================================

        const summary = {
            totalBills: rows.length,

            totalAmount: rows.reduce(
                (sum, row) =>
                    sum + Number(row.Amount || 0),
                0
            ),

            paidBills: rows.filter(
                row => row.EffectiveStatus === "Paid"
            ).length,

            unpaidBills: rows.filter(
                row => row.EffectiveStatus === "Unpaid"
            ).length,

            pendingVerification: rows.filter(
                row =>
                    row.EffectiveStatus === "PendingVerification"
            ).length,

            overdueBills: rows.filter(
                row => row.EffectiveStatus === "Overdue"
            ).length,

            // จำนวนบิลที่ไม่มีค่าใช้จ่าย
            noChargeBills: rows.filter(
                row => row.EffectiveStatus === "NoCharge"
            ).length
        };

        // =====================================
        // 5. Response
        // =====================================

        return res.json({

            success: true,

            currentMonth: selectedMonth,

            months: monthRows.map(
                row => row.Month
            ),

            summary,

            data: rows.map(row => ({

                BillID: row.BillID,

                CustomerID: row.CustomerID,

                CustomerCode: row.CustomerCode,

                CustomerName: row.CustomerName,

                HouseNo: row.HouseNo ?? "-",

                Phone: row.Phone ?? null,

                ReadingID: row.ReadingID,

                BillingMonth: row.BillingMonth,

                UsageUnit:
                    row.UsageUnit === null
                        ? null
                        : Number(row.UsageUnit),

                Amount:
                    row.Amount === null
                        ? null
                        : Number(row.Amount),

                WaterCharge:
                    row.Amount === null
                        ? null
                        : Number(row.Amount),

                TotalAmount:
                    row.Amount === null
                        ? null
                        : Number(row.Amount),

                IssueDate: row.IssueDate,

                DueDate: row.DueDate,

                Status: row.EffectiveStatus,

                PaymentID: row.PaymentID,

                PaymentMethod: row.PaymentMethod,

                PaymentDate: row.PaymentDate,

                PaymentStatus: row.PaymentStatus,

                CreatedAt: row.CreatedAt,

                UpdatedAt: row.UpdatedAt

            }))

        });

    } catch (err) {

        console.error(
            "getBillingWorkspaceData error:",
            err
        );

        return res.status(500).json({

            success: false,

            message:
                err.message ||
                "ไม่สามารถโหลดข้อมูล Billing Workspace ได้"

        });
    }
}
