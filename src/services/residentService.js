
import { pool } from "../config/db.js";
import promptpay from "promptpay-qr";
import QRCode from "qrcode";


// ========================================
// GET RESIDENT PROFILE
// ========================================

export async function getResidentProfile(customerID) {
    const normalizedCustomerID = Number(customerID);

    if (!Number.isInteger(normalizedCustomerID) || normalizedCustomerID <= 0) {
        throw new Error("รหัสลูกบ้านไม่ถูกต้อง");
    }

    const [rows] = await pool.query(
        `
        SELECT
            CustomerID,
            CustomerCode,
            CustomerName,
            HouseNo,
            Phone
        FROM customers
        WHERE CustomerID = ?
        LIMIT 1
        `,
        [normalizedCustomerID]
    );

    return rows[0] ?? null;
}


// ========================================
// UPDATE RESIDENT PROFILE
// ========================================

export async function updateResidentProfile(customerID, data = {}) {
    const normalizedCustomerID = Number(customerID);

    if (!Number.isInteger(normalizedCustomerID) || normalizedCustomerID <= 0) {
        throw new Error("รหัสลูกบ้านไม่ถูกต้อง");
    }

    const customerName = String(data.CustomerName ?? "").trim();
    const houseNo = String(data.HouseNo ?? "").trim();
    const phone = String(data.Phone ?? "").trim();

    if (!customerName) {
        throw new Error("กรุณากรอกชื่อ-นามสกุล");
    }

    if (!houseNo) {
        throw new Error("กรุณากรอกบ้านเลขที่");
    }

    if (!phone) {
        throw new Error("กรุณากรอกเบอร์โทรศัพท์");
    }

    const phoneDigits = phone.replace(/\D/g, "");

    if (
        !/^[0-9+\-()\s]+$/.test(phone) ||
        phoneDigits.length < 9 ||
        phoneDigits.length > 15
    ) {
        throw new Error("รูปแบบเบอร์โทรศัพท์ไม่ถูกต้อง");
    }

    const [result] = await pool.query(
        `
        UPDATE customers
        SET
            CustomerName = ?,
            HouseNo = ?,
            Phone = ?
        WHERE CustomerID = ?
        `,
        [
            customerName,
            houseNo,
            phone,
            normalizedCustomerID
        ]
    );

    if (result.affectedRows === 0) {
        const existingProfile = await getResidentProfile(normalizedCustomerID);

        if (!existingProfile) {
            throw new Error("ไม่พบข้อมูลบัญชีลูกบ้าน");
        }
    }

    return await getResidentProfile(normalizedCustomerID);
}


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
                    AND Amount > 0
                    THEN 1 ELSE 0
                END
            ) AS UnpaidBills,

            SUM(
                CASE
                    WHEN Status = 'PendingVerification'
                    AND Amount > 0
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
                    WHEN Status IN ('Unpaid', 'Overdue')
                    AND Amount > 0
                    AND DueDate < CURDATE()
                    THEN 1 ELSE 0
                END
            ) AS OverdueBills,

            SUM(
                CASE
                    WHEN Status IN ('Unpaid', 'Overdue')
                    AND Amount > 0
                    THEN Amount ELSE 0
                END
            ) AS OutstandingAmount,

            SUM(
                CASE
                    WHEN Status = 'NoCharge'
                    OR Amount = 0
                    THEN 1 ELSE 0
                END
            ) AS NoChargeBills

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
// GENERATE RESIDENT PROMPTPAY QR
//
// GET /api/resident/bills/:billId/qr
//
// - ตรวจสอบเจ้าของบิล
// - ตรวจสอบสถานะบิล
// - ใช้ยอดเงินจากฐานข้อมูล
// - สร้าง QR PromptPay แบบระบุยอดเงิน
// - ส่งกลับเป็น QRDataURL
// ========================================

export async function getResidentBillQR(
    customerID,
    billID
) {
    const normalizedCustomerID = Number(customerID);
    const normalizedBillID = Number(billID);

    if (
        !Number.isSafeInteger(normalizedCustomerID) ||
        normalizedCustomerID <= 0
    ) {
        throw new Error("รหัสลูกบ้านไม่ถูกต้อง");
    }

    if (
        !Number.isSafeInteger(normalizedBillID) ||
        normalizedBillID <= 0
    ) {
        throw new Error("รหัสบิลไม่ถูกต้อง");
    }

    // อ่านหมายเลข PromptPay จาก Backend .env
    const promptPayPhone = String(
        process.env.PROMPTPAY_PHONE ?? ""
    ).replace(/\D/g, "");

    if (!promptPayPhone) {
        throw new Error(
            "ไม่พบข้อมูล PromptPay ของหน่วยงาน"
        );
    }

    // สำหรับการตั้งค่าแบบเบอร์โทรศัพท์ PromptPay
    if (!/^0\d{9}$/.test(promptPayPhone)) {
        throw new Error(
            "รูปแบบหมายเลข PromptPay ไม่ถูกต้อง"
        );
    }

    // ตรวจสอบว่าบิลเป็นของลูกบ้านที่ Login อยู่จริง
    const [billRows] = await pool.query(
        `
        SELECT
            BillID,
            CustomerID,
            BillingMonth,
            Amount,
            DueDate,
            Status

        FROM bills

        WHERE
            BillID = ?
            AND CustomerID = ?

        LIMIT 1
        `,
        [
            normalizedBillID,
            normalizedCustomerID
        ]
    );

    const bill = billRows[0];

    // ไม่พบบิลหรือไม่ใช่เจ้าของบิล
    if (!bill) {
        return null;
    }

    // อนุญาตเฉพาะบิลที่ยังไม่ได้ชำระ
    if (bill.Status !== "Unpaid") {
        throw new Error(
            "บิลนี้ไม่อยู่ในสถานะที่สามารถสร้าง QR ได้"
        );
    }

    // ใช้ยอดเงินจริงจากฐานข้อมูลเท่านั้น
    const amount = Number(bill.Amount);

    if (
        !Number.isFinite(amount) ||
        amount <= 0
    ) {
        throw new Error(
            "ยอดเงินในใบแจ้งหนี้ไม่ถูกต้อง"
        );
    }

    // ปัดเป็นทศนิยม 2 ตำแหน่ง
    const paymentAmount = Number(amount.toFixed(2));

    try {
        // สร้าง PromptPay Payload
        // promptpay-qr ใช้ฟังก์ชันโดยตรง
        const payload = promptpay(
            promptPayPhone,
            {
                amount: paymentAmount
            }
        );

        // ตรวจสอบผลลัพธ์ก่อนนำไปสร้าง QR
        if (
            typeof payload !== "string" ||
            !payload.trim()
        ) {
            throw new Error(
                "ไม่สามารถสร้าง PromptPay Payload ได้"
            );
        }

        // แปลง Payload เป็น QR Code รูปภาพ
        const qrDataURL = await QRCode.toDataURL(
            payload,
            {
                errorCorrectionLevel: "M",
                type: "image/png",
                width: 400,
                margin: 2
            }
        );

        return {
            BillID: Number(bill.BillID),
            BillingMonth: bill.BillingMonth,
            Amount: paymentAmount,
            DueDate: bill.DueDate,
            Status: bill.Status,
            QRDataURL: qrDataURL
        };

    } catch (err) {
        console.error(
            "Generate PromptPay QR Error:",
            err.message
        );

        throw new Error(
            "ไม่สามารถสร้าง QR PromptPay ได้"
        );
    }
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
// CREATE RESIDENT PAYMENT DRAFT
//
// สร้างรายการ Pending เพื่อรับ PaymentID
// ยังไม่เปลี่ยนสถานะบิล
// ========================================

export async function createResidentPaymentDraft(
    customerID,
    data
) {
    const billID = Number(data.BillID);
    const amount = Number(data.Amount);

    const transactionRef = String(
        data.TransactionRef ?? ""
    ).trim();

    const remark = String(
        data.Remark ?? ""
    ).trim();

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

    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        const [billRows] = await connection.query(
            `
            SELECT
                b.BillID,
                b.CustomerID,
                b.Amount,
                b.BillingMonth,
                b.Status,

                c.CustomerCode,
                c.CustomerName,
                c.HouseNo

            FROM bills b

            INNER JOIN customers c
                ON c.CustomerID = b.CustomerID

            WHERE
                b.BillID = ?
                AND b.CustomerID = ?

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
        const [existingPayments] =
            await connection.query(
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

        // สร้างรายการ Pending ก่อนอัปโหลด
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
                ?, ?, ?, 'QR', CURRENT_TIMESTAMP,
                'Pending', '', ?, ?
            )
            `,
            [
                billID,
                customerID,
                amount,
                transactionRef || null,
                remark || null
            ]
        );

        await connection.commit();

        return {
            PaymentID: result.insertId,
            BillID: billID,
            CustomerID: customerID,
            Amount: amount,
            BillingMonth: bill.BillingMonth,

            CustomerCode: bill.CustomerCode,
            CustomerName: bill.CustomerName,
            HouseNo: bill.HouseNo,

            Status: "Pending"
        };

    } catch (err) {
        await connection.rollback();
        throw err;

    } finally {
        connection.release();
    }
}


// ========================================
// FINALIZE RESIDENT PAYMENT
//
// เรียกหลังอัปโหลด Google Drive สำเร็จ
// บันทึก GoogleDriveFileID
// และเปลี่ยนบิลเป็น PendingVerification
// ========================================

export async function finalizeResidentPayment(
    customerID,
    paymentID,
    googleDriveFileID
) {
    const normalizedPaymentID = Number(paymentID);

    const normalizedFileID = String(
        googleDriveFileID || ""
    ).trim();

    if (
        !Number.isInteger(normalizedPaymentID) ||
        normalizedPaymentID <= 0
    ) {
        throw new Error("รหัสรายการชำระเงินไม่ถูกต้อง");
    }

    if (
        !normalizedFileID ||
        normalizedFileID.length > 200
    ) {
        throw new Error("ไม่พบรหัสไฟล์หลักฐานการชำระเงิน");
    }

    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        const [paymentRows] = await connection.query(
            `
            SELECT
                PaymentID,
                BillID,
                CustomerID,
                Status

            FROM payments

            WHERE
                PaymentID = ?
                AND CustomerID = ?

            LIMIT 1
            FOR UPDATE
            `,
            [normalizedPaymentID, customerID]
        );

        const payment = paymentRows[0];

        if (!payment || payment.Status !== "Pending") {
            throw new Error(
                "ไม่พบรายการชำระเงินที่รอดำเนินการ"
            );
        }

        const [updatePayment] = await connection.query(
            `
            UPDATE payments

            SET GoogleDriveFileID = ?

            WHERE
                PaymentID = ?
                AND CustomerID = ?
                AND Status = 'Pending'
            `,
            [
                normalizedFileID,
                normalizedPaymentID,
                customerID
            ]
        );

        if (updatePayment.affectedRows !== 1) {
            throw new Error(
                "ไม่สามารถบันทึกหลักฐานการชำระเงินได้"
            );
        }

        const [updateBill] = await connection.query(
            `
            UPDATE bills

            SET
                Status = 'PendingVerification',
                UpdatedAt = CURRENT_TIMESTAMP

            WHERE
                BillID = ?
                AND CustomerID = ?
                AND Status = 'Unpaid'
                AND Amount > 0
            `,
            [
                payment.BillID,
                customerID
            ]
        );

        if (updateBill.affectedRows !== 1) {
            throw new Error(
                "ไม่สามารถเปลี่ยนสถานะใบแจ้งหนี้ได้"
            );
        }

        await connection.commit();

        return {
            PaymentID: normalizedPaymentID,
            BillID: payment.BillID,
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


// ========================================
// GET RESIDENT WATER USAGE HISTORY
//
// แสดงเฉพาะรายการอ่านมิเตอร์ที่เจ้าหน้าที่
// ยืนยันแล้ว (Confirmed)
// ========================================

export async function getResidentUsageHistory(customerID) {
    const [rows] = await pool.query(
        `
        SELECT
            mr.ReadingID,
            mr.MeterID,
            mr.ReadingMonth,
            mr.PreviousReading,
            mr.CurrentReading,
            mr.UsageUnit,
            mr.ReadingDate,
            mr.Status,
            m.Status AS MeterStatus,

            (
                SELECT mra.AttemptID

                FROM meter_reading_attempts mra

                WHERE
                    mra.ReadingID = mr.ReadingID
                    AND mra.IsSelected = 1
                    AND mra.VerificationStatus = 'Verified'
                    AND mra.GoogleDriveFileID IS NOT NULL
                    AND mra.GoogleDriveFileID <> ''

                ORDER BY
                    mra.VerifiedAt DESC,
                    mra.AttemptID DESC

                LIMIT 1
            ) AS VerifiedImageAttemptID

        FROM meter_readings mr

        INNER JOIN meters m
            ON m.MeterID = mr.MeterID

        WHERE
            m.CustomerID = ?
            AND mr.Status = 'Confirmed'

        ORDER BY
            mr.ReadingMonth DESC,
            mr.ReadingID DESC
        `,
        [customerID]
    );

    return rows;
}


// ========================================
// GET RESIDENT VERIFIED METER IMAGE
// ========================================

export async function getResidentUsageImage(
    customerID,
    readingID
) {
    const normalizedReadingID = Number(readingID);

    if (
        !Number.isInteger(normalizedReadingID) ||
        normalizedReadingID <= 0
    ) {
        throw new Error("รหัสประวัติการใช้น้ำไม่ถูกต้อง");
    }

    const [rows] = await pool.query(
        `
        SELECT
            mra.AttemptID,
            mra.GoogleDriveFileID

        FROM meter_readings mr

        INNER JOIN meters m
            ON m.MeterID = mr.MeterID

        INNER JOIN meter_reading_attempts mra
            ON mra.ReadingID = mr.ReadingID

        WHERE
            mr.ReadingID = ?
            AND m.CustomerID = ?
            AND mr.Status = 'Confirmed'
            AND mra.IsSelected = 1
            AND mra.VerificationStatus = 'Verified'
            AND mra.GoogleDriveFileID IS NOT NULL
            AND mra.GoogleDriveFileID <> ''

        ORDER BY
            mra.VerifiedAt DESC,
            mra.AttemptID DESC

        LIMIT 1
        `,
        [normalizedReadingID, customerID]
    );

    return rows[0] ?? null;
}


// ========================================
// DELETE PAYMENT DRAFT
//
// ลบเฉพาะรายการ Pending ที่ยังไม่มี File ID
// ========================================

export async function deleteResidentPaymentDraft(
    customerID,
    paymentID
) {
    const normalizedPaymentID = Number(paymentID);

    if (
        !Number.isInteger(normalizedPaymentID) ||
        normalizedPaymentID <= 0
    ) {
        return false;
    }

    const [result] = await pool.query(
        `
        DELETE FROM payments

        WHERE
            PaymentID = ?
            AND CustomerID = ?
            AND Status = 'Pending'
            AND (
                GoogleDriveFileID IS NULL
                OR GoogleDriveFileID = ''
            )
        `,
        [
            normalizedPaymentID,
            customerID
        ]
    );

    return result.affectedRows === 1;
}
