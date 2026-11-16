
import { pool } from "../config/db.js";

// =====================================
// Create Payment
// =====================================

export async function createPayment(data) {
    const {
        BillID,
        PaymentDate,
        Amount,
        PaymentMethod,
        SlipPath,
        TransactionRef,
        Remark
    } = data;

    if (!BillID) {
        throw new Error("กรุณาระบุ BillID");
    }

    const paymentAmount = Number(Amount);

    if (
        Amount === undefined ||
        Amount === null ||
        !Number.isFinite(paymentAmount) ||
        paymentAmount <= 0
    ) {
        throw new Error("จำนวนเงินไม่ถูกต้อง");
    }

    const method = PaymentMethod || "Cash";

    if (!["QR", "Cash"].includes(method)) {
        throw new Error("วิธีชำระเงินไม่ถูกต้อง");
    }

    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        // 1. ตรวจสอบใบแจ้งหนี้และล็อกแถวระหว่างทำรายการ
        const [bills] = await connection.query(
            `
            SELECT
                BillID,
                CustomerID,
                Amount,
                Status
            FROM bills
            WHERE BillID = ?
            LIMIT 1
            FOR UPDATE
            `,
            [BillID]
        );

        if (bills.length === 0) {
            throw new Error("ไม่พบใบแจ้งหนี้");
        }

        const bill = bills[0];

        if (["Paid", "Cancelled"].includes(bill.Status)) {
            throw new Error(
                "ใบแจ้งหนี้นี้ไม่สามารถรับชำระได้"
            );
        }

        // 2. ตรวจสอบยอดชำระให้ตรงกับยอดบิล
        const billAmount = Number(bill.Amount);

        if (Math.abs(paymentAmount - billAmount) > 0.001) {
            throw new Error(
                `ยอดชำระต้องเท่ากับยอดใบแจ้งหนี้ ${billAmount.toFixed(2)} บาท`
            );
        }

        // 3. ป้องกันการสร้างรายการซ้ำที่ยังใช้งานอยู่
        const [existingPayments] = await connection.query(
            `
            SELECT PaymentID
            FROM payments
            WHERE BillID = ?
              AND Status IN ('Pending', 'UnderReview', 'Verified')
            LIMIT 1
            `,
            [BillID]
        );

        if (existingPayments.length > 0) {
            throw new Error(
                "ใบแจ้งหนี้นี้มีรายการชำระที่กำลังดำเนินการหรือยืนยันแล้ว"
            );
        }

        // 4. สร้างรายการชำระ
        // ยังไม่ถือว่าชำระสำเร็จจนกว่าจะมีการยืนยัน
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
            VALUES (?, ?, ?, ?, ?, 'Pending', ?, ?, ?)
            `,
            [
                bill.BillID,
                bill.CustomerID,
                paymentAmount,
                method,
                PaymentDate || new Date(),
                SlipPath || null,
                TransactionRef || null,
                Remark || null
            ]
        );

        // 5. เปลี่ยนสถานะบิลเป็นรอตรวจสอบ
        // ไม่ตั้ง Paid จนกว่าจะยืนยันการรับชำระ
        await connection.query(
            `
            UPDATE bills
            SET Status = 'PendingVerification'
            WHERE BillID = ?
            `,
            [BillID]
        );

        await connection.commit();

        return {
            PaymentID: result.insertId,
            BillID: bill.BillID,
            CustomerID: bill.CustomerID,
            Amount: paymentAmount,
            PaymentMethod: method,
            PaymentDate: PaymentDate || new Date(),
            Status: "Pending",
            SlipPath: SlipPath || null,
            TransactionRef: TransactionRef || null,
            Remark: Remark || null
        };
    } catch (err) {
        await connection.rollback();
        throw err;
    } finally {
        connection.release();
    }
}


// =====================================
// Get Payment By Bill
// =====================================

export async function getPaymentByBillId(billId) {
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
            p.VerifiedBy,
            p.VerifiedAt
        FROM payments p
        WHERE p.BillID = ?
        ORDER BY p.PaymentID DESC
        LIMIT 1
        `,
        [billId]
    );

    return rows[0] || null;
}


// =====================================
// Get Payments
// =====================================

export async function getPayments() {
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
            p.VerifiedBy,
            p.VerifiedAt,
            b.Amount AS BillAmount,
            b.BillingMonth,
            b.Status AS BillStatus,
            c.CustomerCode,
            c.CustomerName,
            c.HouseNo
        FROM payments p
        INNER JOIN bills b
            ON p.BillID = b.BillID
        INNER JOIN customers c
            ON p.CustomerID = c.CustomerID
        ORDER BY
            p.PaymentDate DESC,
            p.PaymentID DESC
        `
    );

    return rows;
}
