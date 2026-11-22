import { pool } from "../config/db.js";

// ========================================
// DASHBOARD
// ========================================

export async function getResidentDashboardData(customerID) {
    const [rows] = await pool.query(
        `
        SELECT
            COUNT(*) AS TotalBills,

            SUM(
                CASE
                    WHEN Status = 'Unpaid'
                    THEN 1 ELSE 0
                END
            ) AS UnpaidBills,

            SUM(
                CASE
                    WHEN Status = 'PendingVerification'
                    THEN 1 ELSE 0
                END
            ) AS PendingBills,

            SUM(
                CASE
                    WHEN Status = 'Paid'
                    THEN 1 ELSE 0
                END
            ) AS PaidBills,

            SUM(
                CASE
                    WHEN Status = 'Unpaid'
                    AND DueDate < CURDATE()
                    THEN 1 ELSE 0
                END
            ) AS OverdueBills,

            COALESCE(
                SUM(
                    CASE
                        WHEN Status = 'Unpaid'
                        THEN Amount ELSE 0
                    END
                ),
                0
            ) AS OutstandingAmount

        FROM bills
        WHERE CustomerID = ?
        `,
        [customerID]
    );

    const [recentBills] = await pool.query(
        `
        SELECT
            BillID,
            BillingMonth,
            UsageUnit,
            Amount,
            IssueDate,
            DueDate,
            Status
        FROM bills
        WHERE CustomerID = ?
        ORDER BY BillingMonth DESC, BillID DESC
        LIMIT 5
        `,
        [customerID]
    );

    return {
        summary: rows[0],
        recentBills
    };
}

// ========================================
// GET RESIDENT BILLS
// ========================================

export async function getResidentBills(customerID) {
    const [rows] = await pool.query(
        `
        SELECT
            b.BillID,
            b.CustomerID,
            b.ReadingID,
            b.BillingMonth,
            b.UsageUnit,
            b.Amount,
            b.IssueDate,
            b.DueDate,
            b.Status

        FROM bills b

        WHERE b.CustomerID = ?

        ORDER BY
            b.BillingMonth DESC,
            b.BillID DESC
        `,
        [customerID]
    );

    return rows;
}

// ========================================
// GET RESIDENT BILL DETAIL
// ========================================

export async function getResidentBillDetail(
    customerID,
    billID
) {
    const [rows] = await pool.query(
        `
        SELECT
            b.BillID,
            b.CustomerID,
            b.ReadingID,
            b.BillingMonth,
            b.UsageUnit,
            b.Amount,
            b.IssueDate,
            b.DueDate,
            b.Status,

            c.CustomerCode,
            c.CustomerName,
            c.HouseNo,
            c.Phone,

            mr.PreviousReading,
            mr.CurrentReading

        FROM bills b

        INNER JOIN customers c
            ON c.CustomerID = b.CustomerID

        LEFT JOIN meter_readings mr
            ON mr.ReadingID = b.ReadingID

        WHERE
            b.BillID = ?
            AND b.CustomerID = ?

        LIMIT 1
        `,
        [billID, customerID]
    );

    return rows[0] ?? null;
}

// ========================================
// GET RESIDENT PAYMENT HISTORY
// ========================================

export async function getResidentPaymentHistory(
    customerID
) {
    const [rows] = await pool.query(
        `
        SELECT
            p.PaymentID,
            p.BillID,
            p.CustomerID,
            p.PaymentDate,
            p.Amount,
            p.PaymentMethod,
            p.Status,
            p.SlipPath,
            p.TransactionRef,
            p.Remark,

            b.BillingMonth,
            b.DueDate

        FROM payments p

        INNER JOIN bills b
            ON b.BillID = p.BillID

        WHERE p.CustomerID = ?

        ORDER BY
            p.PaymentDate DESC,
            p.PaymentID DESC
        `,
        [customerID]
    );

    return rows;
}

// ========================================
// SUBMIT RESIDENT PAYMENT
// ========================================

export async function createResidentPayment(
    customerID,
    data
) {
    const billID = Number(data.BillID);
    const amount = Number(data.Amount);

    const paymentMethod = "QR";
    const slipPath = String(data.SlipPath ?? "").trim();
    const transactionRef = String(
        data.TransactionRef ?? ""
    ).trim();

    const remark = String(data.Remark ?? "").trim();

    if (
        !Number.isInteger(billID) ||
        billID <= 0
    ) {
        throw new Error("รหัสบิลไม่ถูกต้อง");
    }

    if (
        !Number.isFinite(amount) ||
        amount <= 0
    ) {
        throw new Error("จำนวนเงินไม่ถูกต้อง");
    }

    if (!slipPath) {
        throw new Error("กรุณาแนบหลักฐานการชำระเงิน");
    }

    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        // ตรวจสอบบิลและล็อกแถวระหว่างทำรายการ
        const [billRows] = await connection.query(
            `
            SELECT
                BillID,
                CustomerID,
                Amount,
                Status

            FROM bills

            WHERE
                BillID = ?
                AND CustomerID = ?

            LIMIT 1
            FOR UPDATE
            `,
            [billID, customerID]
        );

        const bill = billRows[0];

        if (!bill) {
            throw new Error(
                "ไม่พบบิลนี้ หรือคุณไม่มีสิทธิ์เข้าถึงบิล"
            );
        }

        if (bill.Status !== "Unpaid") {
            throw new Error(
                "บิลนี้ไม่อยู่ในสถานะที่สามารถแจ้งชำระเงินได้"
            );
        }

        const billAmount = Number(bill.Amount);

        if (
            Math.abs(amount - billAmount) > 0.01
        ) {
            throw new Error(
                "จำนวนเงินที่แจ้งชำระไม่ตรงกับยอดในใบแจ้งหนี้"
            );
        }

        // ป้องกันการแจ้งชำระซ้ำ
        const [existingPayments] = await connection.query(
            `
            SELECT PaymentID

            FROM payments

            WHERE
                BillID = ?
                AND CustomerID = ?
                AND Status IN (
                    'Pending',
                    'UnderReview',
                    'Verified'
                )

            LIMIT 1
            FOR UPDATE
            `,
            [billID, customerID]
        );

        if (existingPayments.length > 0) {
            throw new Error(
                "บิลนี้มีรายการชำระเงินอยู่แล้ว"
            );
        }

        // บันทึกรายการชำระเงิน
        const [result] = await connection.query(
            `
            INSERT INTO payments (
                BillID,
                CustomerID,
                Amount,
                PaymentMethod,
                PaymentDate,
                Status,
                SlipPath,
                TransactionRef,
                Remark
            )

            VALUES (
                ?, ?, ?, ?, CURRENT_TIMESTAMP,
                'Pending', ?, ?, ?
            )
            `,
            [
                billID,
                customerID,
                amount,
                paymentMethod,
                slipPath,
                transactionRef || null,
                remark || null
            ]
        );

        // เปลี่ยนสถานะบิลเป็นรอตรวจสอบ
        await connection.query(
            `
            UPDATE bills

            SET
                Status = 'PendingVerification',
                UpdatedAt = CURRENT_TIMESTAMP

            WHERE
                BillID = ?
                AND CustomerID = ?
                AND Status = 'Unpaid'
            `,
            [billID, customerID]
        );

        await connection.commit();

        return {
            PaymentID: result.insertId,
            BillID: billID,
            Amount: amount,
            Status: "Pending",
            Message: "ส่งหลักฐานการชำระเงินเรียบร้อยแล้ว"
        };

    } catch (err) {
        await connection.rollback();
        throw err;

    } finally {
        connection.release();
    }
}