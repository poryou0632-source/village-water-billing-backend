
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

    const method = PaymentMethod;

    if (method !== "QR") {
        throw new Error("รายการชำระเงินผ่านช่องทางนี้รองรับเฉพาะ QR");
    }

    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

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

        if (bill.Status === "NoCharge" || Number(bill.Amount) === 0) {
            throw new Error("ใบแจ้งหนี้นี้ไม่มีค่าใช้จ่าย ไม่ต้องชำระเงิน");
        }

        if (["Paid", "Cancelled"].includes(bill.Status)) {
            throw new Error("ใบแจ้งหนี้นี้ไม่สามารถรับชำระได้");
        }

        const billAmount = Number(bill.Amount);

        if (Math.abs(paymentAmount - billAmount) > 0.001) {
            throw new Error(
                `ยอดชำระต้องเท่ากับยอดใบแจ้งหนี้ ${billAmount.toFixed(2)} บาท`
            );
        }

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
// Record Cash Payment
// Admin รับเงินสดและยืนยันการชำระทันที
// =====================================

export async function recordCashPayment(data, adminId) {
    const {
        BillID,
        PaymentDate,
        Amount,
        TransactionRef,
        Remark
    } = data;

    if (!BillID || !/^\d+$/.test(String(BillID))) {
        throw new Error("กรุณาระบุ BillID ให้ถูกต้อง");
    }

    if (!adminId || !Number.isInteger(Number(adminId))) {
        throw new Error("ไม่พบข้อมูลผู้รับชำระเงิน");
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

    const remark = String(Remark || "").trim();

    if (remark.length > 255) {
        throw new Error("หมายเหตุต้องไม่เกิน 255 ตัวอักษร");
    }

    const transactionRef = String(TransactionRef || "").trim();

    if (transactionRef.length > 100) {
        throw new Error("เลขอ้างอิงธุรกรรมต้องไม่เกิน 100 ตัวอักษร");
    }

    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        // ล็อกใบแจ้งหนี้ ป้องกันการรับชำระซ้ำ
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

        if (!["Unpaid", "Overdue"].includes(bill.Status)) {
            throw new Error(
                "ใบแจ้งหนี้นี้ไม่อยู่ในสถานะที่สามารถรับเงินสดได้"
            );
        }

        const billAmount = Number(bill.Amount);

        if (Math.abs(paymentAmount - billAmount) > 0.001) {
            throw new Error(
                `ยอดชำระต้องเท่ากับยอดใบแจ้งหนี้ ${billAmount.toFixed(2)} บาท`
            );
        }

        // ตรวจสอบรายการชำระเงินที่ยังดำเนินการอยู่
        const [existingPayments] = await connection.query(
            `
            SELECT PaymentID
            FROM payments
            WHERE BillID = ?
              AND Status IN ('Pending', 'UnderReview', 'Verified')
            LIMIT 1
            `,
            [bill.BillID]
        );

        if (existingPayments.length > 0) {
            throw new Error(
                "ใบแจ้งหนี้นี้มีรายการชำระเงินอยู่แล้ว ไม่สามารถรับเงินซ้ำได้"
            );
        }

        // บันทึกรายการเงินสดและยืนยันโดย Admin ทันที
        const [result] = await connection.query(
            `
            INSERT INTO payments (
                BillID,
                CustomerID,
                Amount,
                PaymentMethod,
                PaymentDate,
                Status,
                TransactionRef,
                Remark,
                VerifiedBy,
                VerifiedAt
            )
            VALUES (?, ?, ?, 'Cash', ?, 'Verified', ?, ?, ?, NOW())
            `,
            [
                bill.BillID,
                bill.CustomerID,
                paymentAmount,
                PaymentDate || new Date(),
                transactionRef || null,
                remark || null,
                Number(adminId)
            ]
        );

        // เปลี่ยนสถานะ Bill เป็น Paid
        await connection.query(
            `
            UPDATE bills
            SET Status = 'Paid'
            WHERE BillID = ?
            `,
            [bill.BillID]
        );

        await connection.commit();

        return {
            PaymentID: result.insertId,
            BillID: bill.BillID,
            CustomerID: bill.CustomerID,
            Amount: paymentAmount,
            PaymentMethod: "Cash",
            PaymentDate: PaymentDate || new Date(),
            Status: "Verified",
            VerifiedBy: Number(adminId),
            BillStatus: "Paid",
            TransactionRef: transactionRef || null,
            Remark: remark || null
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
            p.GoogleDriveFileID,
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
            p.GoogleDriveFileID,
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


// =====================================
// Approve Payment
// =====================================

export async function approvePayment(paymentId, adminId) {
    if (!/^\d+$/.test(String(paymentId)) || Number(paymentId) <= 0) {
        throw new Error("PaymentID ไม่ถูกต้อง");
    }

    if (!adminId || !Number.isInteger(Number(adminId))) {
        throw new Error("ไม่พบข้อมูลผู้ตรวจสอบ");
    }

    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        // ล็อกรายการชำระเงิน
        const [payments] = await connection.query(
            `
            SELECT
                PaymentID,
                BillID,
                Amount,
                PaymentMethod,
                Status
            FROM payments
            WHERE PaymentID = ?
            LIMIT 1
            FOR UPDATE
            `,
            [paymentId]
        );

        if (payments.length === 0) {
            throw new Error("ไม่พบรายการชำระเงิน");
        }

        const payment = payments[0];

        if (payment.PaymentMethod !== "QR") {
            throw new Error("สามารถอนุมัติได้เฉพาะรายการชำระผ่าน QR");
        }

        if (!["Pending", "UnderReview"].includes(payment.Status)) {
            throw new Error("รายการชำระเงินนี้ไม่อยู่ในสถานะที่อนุมัติได้");
        }

        // ล็อกใบแจ้งหนี้
        const [bills] = await connection.query(
            `
            SELECT
                BillID,
                Amount,
                Status
            FROM bills
            WHERE BillID = ?
            LIMIT 1
            FOR UPDATE
            `,
            [payment.BillID]
        );

        if (bills.length === 0) {
            throw new Error("ไม่พบใบแจ้งหนี้");
        }

        const bill = bills[0];

        if (bill.Status === "NoCharge" || Number(bill.Amount) === 0) {
            throw new Error("ใบแจ้งหนี้นี้ไม่มีค่าใช้จ่าย ไม่สามารถอนุมัติการชำระเงินได้");
        }

        if (["Paid", "Cancelled"].includes(bill.Status)) {
            throw new Error("ใบแจ้งหนี้นี้ไม่สามารถอนุมัติการชำระเงินได้");
        }

        if (
            Math.abs(Number(payment.Amount) - Number(bill.Amount)) > 0.001
        ) {
            throw new Error("ยอดชำระเงินไม่ตรงกับยอดใบแจ้งหนี้");
        }

        // อนุมัติรายการชำระเงิน
        await connection.query(
            `
            UPDATE payments
            SET
                Status = 'Verified',
                VerifiedBy = ?,
                VerifiedAt = NOW()
            WHERE PaymentID = ?
            `,
            [Number(adminId), paymentId]
        );

        // เปลี่ยนสถานะใบแจ้งหนี้เป็นชำระแล้ว
        await connection.query(
            `
            UPDATE bills
            SET Status = 'Paid'
            WHERE BillID = ?
            `,
            [payment.BillID]
        );

        await connection.commit();

        return {
            PaymentID: Number(paymentId),
            BillID: payment.BillID,
            Status: "Verified",
            BillStatus: "Paid"
        };
    } catch (err) {
        await connection.rollback();
        throw err;
    } finally {
        connection.release();
    }
}


// =====================================
// Reject Payment
// =====================================

export async function rejectPayment(paymentId, adminId, remark) {
    if (!/^\d+$/.test(String(paymentId)) || Number(paymentId) <= 0) {
        throw new Error("PaymentID ไม่ถูกต้อง");
    }

    if (!adminId || !Number.isInteger(Number(adminId))) {
        throw new Error("ไม่พบข้อมูลผู้ตรวจสอบ");
    }

    const rejectRemark = String(remark || "").trim();

    if (!rejectRemark) {
        throw new Error("กรุณาระบุเหตุผลในการปฏิเสธ");
    }

    if (rejectRemark.length > 255) {
        throw new Error("เหตุผลในการปฏิเสธต้องไม่เกิน 255 ตัวอักษร");
    }

    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        // ล็อกรายการชำระเงิน
        const [payments] = await connection.query(
            `
            SELECT
                PaymentID,
                BillID,
                PaymentMethod,
                Status
            FROM payments
            WHERE PaymentID = ?
            LIMIT 1
            FOR UPDATE
            `,
            [paymentId]
        );

        if (payments.length === 0) {
            throw new Error("ไม่พบรายการชำระเงิน");
        }

        const payment = payments[0];

        if (payment.PaymentMethod !== "QR") {
            throw new Error("สามารถปฏิเสธได้เฉพาะรายการชำระผ่าน QR");
        }

        if (!["Pending", "UnderReview"].includes(payment.Status)) {
            throw new Error("รายการชำระเงินนี้ไม่อยู่ในสถานะที่ปฏิเสธได้");
        }

        // ล็อกใบแจ้งหนี้
        const [bills] = await connection.query(
            `
            SELECT BillID, Status
            FROM bills
            WHERE BillID = ?
            LIMIT 1
            FOR UPDATE
            `,
            [payment.BillID]
        );

        if (bills.length === 0) {
            throw new Error("ไม่พบใบแจ้งหนี้");
        }

        if (bills[0].Status === "Paid") {
            throw new Error("ใบแจ้งหนี้นี้ชำระเงินแล้ว ไม่สามารถปฏิเสธรายการได้");
        }

        // บันทึกการปฏิเสธ
        await connection.query(
            `
            UPDATE payments
            SET
                Status = 'Rejected',
                Remark = ?
            WHERE PaymentID = ?
            `,
            [rejectRemark, paymentId]
        );

        // ตรวจสอบว่ามีรายการชำระอื่นที่ยังดำเนินการอยู่หรือไม่
        const [activePayments] = await connection.query(
            `
            SELECT PaymentID
            FROM payments
            WHERE BillID = ?
              AND Status IN ('Pending', 'UnderReview', 'Verified')
            LIMIT 1
            `,
            [payment.BillID]
        );

        // หากไม่มีรายการอื่นที่ยังดำเนินการ ให้คืนสถานะบิลเป็น Unpaid
        if (activePayments.length === 0) {
            await connection.query(
                `
                UPDATE bills
                SET Status = 'Unpaid'
                WHERE BillID = ?
                AND Status = 'PendingVerification'
                AND Amount > 0
                `,
                [payment.BillID]
            );
        }

        await connection.commit();

        return {
            PaymentID: Number(paymentId),
            BillID: payment.BillID,
            Status: "Rejected",
            Remark: rejectRemark
        };
    } catch (err) {
        await connection.rollback();
        throw err;
    } finally {
        connection.release();
    }
}

// =====================================
// Get Payment Slip File ID
// =====================================

export async function getPaymentSlipFileId(paymentId) {
    if (!/^\d+$/.test(String(paymentId)) || Number(paymentId) <= 0) {
        throw new Error("PaymentID ไม่ถูกต้อง");
    }

    const [rows] = await pool.query(
        `
        SELECT
            PaymentID,
            GoogleDriveFileID,
            SlipPath
        FROM payments
        WHERE PaymentID = ?
        LIMIT 1
        `,
        [paymentId]
    );

    if (rows.length === 0) {
        throw new Error("ไม่พบรายการชำระเงิน");
    }

    const payment = rows[0];

    // รองรับข้อมูลใหม่และข้อมูลเก่า
    const fileId =
        payment.GoogleDriveFileID ||
        payment.SlipPath;

    if (!fileId) {
        throw new Error("ไม่พบไฟล์สลิปของรายการชำระเงินนี้");
    }

    return {
        PaymentID: payment.PaymentID,
        FileID: fileId
    };
}
