// src/controllers/billingWorkspaceController.js

import { pool } from "../config/db.js";

// =====================================
// GET Billing Workspace
// GET /api/billing
// =====================================

export async function getBillingWorkspaceData(
    req,
    res
) {

    try {

        const month =
            req.query.month || null;

        // =====================================
        // Query Billing Workspace
        // =====================================
        
        let query = `
            SELECT
                b.BillID,
                b.CustomerID,
                b.ReadingID,
                b.BillingMonth,

                b.UsageUnit,
                b.Amount,

                b.IssueDate,
                b.DueDate,
                b.Status AS BillStatus,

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

            WHERE 1 = 1
        `;

        const params = [];

        // =====================================
        // Filter Billing Month
        // =====================================

        if (month) {

            query += `
                AND DATE_FORMAT(
                    b.BillingMonth,
                    '%Y-%m'
                ) = ?
            `;

            params.push(month);

        }

        query += `
            ORDER BY
                b.BillingMonth DESC,
                c.CustomerCode ASC
        `;

        // =====================================
        // Execute
        // =====================================

        const [rows] =
            await pool.query(
                query,
                params
            );

        // =====================================
        // Available Billing Months
        // =====================================

        const [monthRows] =
            await pool.query(`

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
        // Summary
        // =====================================

        const summary = {

            totalBills:
                rows.length,

            totalAmount:
                rows.reduce(
                    (sum, row) =>
                        sum + Number(
                            row.Amount || 0
                        ),
                    0
                ),

            paidBills:
                rows.filter(
                    row =>
                        row.BillStatus === "Paid"
                ).length,

            unpaidBills:
                rows.filter(
                    row =>
                        row.BillStatus === "Unpaid"
                ).length,

            pendingVerification:
                rows.filter(
                    row =>
                        row.BillStatus ===
                        "PendingVerification"
                ).length,

            overdueBills:
                rows.filter(
                    row =>
                        row.BillStatus === "Overdue"
                ).length

        };

        // =====================================
        // Response
        // =====================================

        return res.json({

            success: true,

            currentMonth:
                month,

            months:
                monthRows.map(
                    row => row.Month
                ),

            summary,

            data:
                rows.map(row => ({

                    BillID:
                        row.BillID,

                    CustomerID:
                        row.CustomerID,

                    CustomerCode:
                        row.CustomerCode,

                    CustomerName:
                        row.CustomerName,

                    HouseNo:
                        row.HouseNo ?? "-",

                    Phone:
                        row.Phone ?? null,

                    ReadingID:
                        row.ReadingID,

                    BillingMonth:
                        row.BillingMonth,

                    UsageUnit:
                        row.UsageUnit === null
                            ? null
                            : Number(
                                row.UsageUnit
                            ),

                    Amount:
    row.Amount === null
        ? null
        : Number(row.Amount),

// ค่าน้ำหน่วยละ 6 บาท ไม่มีค่าบริการเพิ่มเติม
WaterCharge:
    row.Amount === null
        ? null
        : Number(row.Amount),

ge: 0,

TotalAmount:
    row.Amount === null
        ? null
        : Number(row.Amount),

                    IssueDate:
                        row.IssueDate,

                    DueDate:
                        row.DueDate,

                    Status:
                        row.BillStatus,

                    PaymentID:
                        row.PaymentID,

                    PaymentMethod:
                        row.PaymentMethod,

                    PaymentDate:
                        row.PaymentDate,

                    PaymentStatus:
                        row.PaymentStatus,

                    CreatedAt:
                        row.CreatedAt,

                    UpdatedAt:
                        row.UpdatedAt

                }))

        });

    }

    catch (err) {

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