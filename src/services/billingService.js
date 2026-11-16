
import { pool } from "../config/db.js";
import { generateInvoicePDF } from "../utils/invoiceGenerator.js";

const PRICE_PER_UNIT = 6;

// =====================================
// Helpers
// =====================================

function validateMonth(month) {
    if (
        typeof month !== "string" ||
        !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)
    ) {
        throw new Error("กรุณาระบุเดือนในรูปแบบ YYYY-MM");
    }
}

function toNumber(value) {
    if (value === null || value === undefined || value === "") {
        return null;
    }

    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function makeReferenceNo(billId, billingMonth) {
    return `WTR${billingMonth.replace("-", "").substring(2)}-${billId}`;
}

// =====================================
// POST /api/billing/generate
// =====================================

export async function generateBills(month) {
    validateMonth(month);

    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        const monthStart = `${month}-01`;

        // 1. อ่านบิลที่มีอยู่แล้วของเดือนนี้
        const [existingBills] = await connection.query(
            `
            SELECT
                BillID,
                CustomerID,
                ReadingID,
                UsageUnit,
                Amount,
                Status
            FROM bills
            WHERE BillingMonth >= ?
              AND BillingMonth < DATE_ADD(?, INTERVAL 1 MONTH)
            FOR UPDATE
            `,
            [monthStart, monthStart]
        );

        const billsByReading = new Map();
        const customersWithBills = new Set();

        for (const bill of existingBills) {
            billsByReading.set(
                String(bill.ReadingID),
                bill
            );

            customersWithBills.add(
                String(bill.CustomerID)
            );
        }

        // 2. ดึงข้อมูลมิเตอร์ที่ยืนยันแล้ว
        const [readings] = await connection.query(
            `
            SELECT
                mr.ReadingID,
                mr.MeterID,
                mr.ReadingMonth,
                mr.PreviousReading,
                mr.CurrentReading,
                mr.UsageUnit,
                mr.Status AS ReadingStatus,
                m.CustomerID,
                c.Status AS CustomerStatus,
                m.Status AS MeterStatus
            FROM meter_readings mr
            INNER JOIN meters m
                ON m.MeterID = mr.MeterID
            INNER JOIN customers c
                ON c.CustomerID = m.CustomerID
            WHERE mr.ReadingMonth >= ?
              AND mr.ReadingMonth < DATE_ADD(?, INTERVAL 1 MONTH)
              AND mr.Status = 'Verified'
              AND c.Status = 'Active'
              AND m.Status = 'Active'
            ORDER BY mr.ReadingID
            FOR UPDATE
            `,
            [monthStart, monthStart]
        );

        if (readings.length === 0) {
            throw new Error(
                "ไม่พบข้อมูลมิเตอร์สถานะ Verified ที่พร้อมสร้างบิล"
            );
        }

        // 3. วันที่ออกบิลและวันครบกำหนดชำระ
        // ใช้วันปัจจุบันตามเวลาท้องถิ่นของ Backend
        const now = new Date();

        const issueDate = [
            now.getFullYear(),
            String(now.getMonth() + 1).padStart(2, "0"),
            String(now.getDate()).padStart(2, "0")
        ].join("-");

        const due = new Date(
            now.getFullYear(),
            now.getMonth(),
            now.getDate() + 5
        );

        const dueDate = [
            due.getFullYear(),
            String(due.getMonth() + 1).padStart(2, "0"),
            String(due.getDate()).padStart(2, "0")
        ].join("-");

        // 4. ซิงก์บิลทีละรายการ
        let created = 0;
        let updated = 0;
        let unchanged = 0;

        const skipped = [];
        const seenCustomers = new Set();

        for (const reading of readings) {
            const readingID = String(reading.ReadingID);
            const customerID = String(reading.CustomerID);

            const previous = toNumber(
                reading.PreviousReading
            );

            const current = toNumber(
                reading.CurrentReading
            );

            const usage = toNumber(
                reading.UsageUnit
            );

            const existingBill = billsByReading.get(
                readingID
            );

            // ตรวจสอบความถูกต้องของข้อมูลมิเตอร์
            let reason = null;

            if (
                previous === null ||
                current === null ||
                usage === null
            ) {
                reason = "ข้อมูลเลขมิเตอร์หรือปริมาณน้ำไม่ครบ";
            } else if (
                previous < 0 ||
                current < 0 ||
                usage < 0
            ) {
                reason = "พบค่ามิเตอร์หรือปริมาณน้ำติดลบ";
            } else if (current < previous) {
                reason = "เลขมิเตอร์ปัจจุบันน้อยกว่าเลขครั้งก่อน";
            } else if (current - previous !== usage) {
                reason = "UsageUnit ไม่ตรงกับผลต่างเลขมิเตอร์";
            }

            if (reason) {
                skipped.push({
                    readingID: reading.ReadingID,
                    customerID: reading.CustomerID,
                    reason
                });

                continue;
            }

            const amount = Number(
                (usage * PRICE_PER_UNIT).toFixed(2)
            );

            // 5. ถ้ามีบิลของ ReadingID นี้แล้ว
            if (existingBill) {
                seenCustomers.add(customerID);

                // ไม่เปลี่ยนบิลที่ไม่ใช่ Unpaid
                if (existingBill.Status !== "Unpaid") {
                    unchanged++;

                    skipped.push({
                        readingID: reading.ReadingID,
                        customerID: reading.CustomerID,
                        reason:
                            `บิลเดิมมีสถานะ ${existingBill.Status} ` +
                            "จึงไม่อัปเดตยอดอัตโนมัติ"
                    });

                    continue;
                }

                // อัปเดตเฉพาะเมื่อยอดหรือหน่วยเปลี่ยนจริง
                const oldUsage = Number(
                    existingBill.UsageUnit
                );

                const oldAmount = Number(
                    existingBill.Amount
                );

                if (
                    oldUsage !== usage ||
                    oldAmount !== amount
                ) {
                    await connection.query(
                        `
                        UPDATE bills
                        SET UsageUnit = ?,
                            Amount = ?,
                            UpdatedAt = CURRENT_TIMESTAMP
                        WHERE BillID = ?
                          AND Status = 'Unpaid'
                        `,
                        [
                            usage,
                            amount,
                            existingBill.BillID
                        ]
                    );

                    updated++;
                } else {
                    unchanged++;
                }

                continue;
            }

            // 6. ป้องกันสร้างบิลอีกใบให้ลูกบ้านคนเดิม
            if (
                customersWithBills.has(customerID) ||
                seenCustomers.has(customerID)
            ) {
                skipped.push({
                    readingID: reading.ReadingID,
                    customerID: reading.CustomerID,
                    reason:
                        "ลูกบ้านรายนี้มีบิลในเดือนนี้แล้ว"
                });

                continue;
            }

            // 7. สร้างบิลใหม่
            await connection.query(
                `
                INSERT INTO bills (
                    CustomerID,
                    ReadingID,
                    BillingMonth,
                    UsageUnit,
                    Amount,
                    IssueDate,
                    DueDate,
                    Status
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, 'Unpaid')
                `,
                [
                    reading.CustomerID,
                    reading.ReadingID,
                    monthStart,
                    usage,
                    amount,
                    issueDate,
                    dueDate
                ]
            );

            created++;

            customersWithBills.add(customerID);
            seenCustomers.add(customerID);
        }

        await connection.commit();

        return {
            success: true,
            month,
            pricePerUnit: PRICE_PER_UNIT,
            created,
            updated,
            unchanged,
            skippedCount: skipped.length,
            skipped
        };
    } catch (err) {
        await connection.rollback();

        if (err.code === "ER_DUP_ENTRY") {
            throw new Error(
                "พบข้อมูลบิลซ้ำ กรุณาตรวจสอบ ReadingID และบิลของเดือนนี้"
            );
        }

        throw err;
    } finally {
        connection.release();
    }
}


// =====================================
// GET /api/billing/export/pdf
// =====================================

export async function exportBillingPDF(month, res) {
    validateMonth(month);

    const monthStart = `${month}-01`;

    const [bills] = await pool.query(
        `
        SELECT
            b.BillID,
            CONCAT(
                'WTR',
                DATE_FORMAT(b.BillingMonth, '%y%m'),
                '-',
                b.BillID
            ) AS ReferenceNo,
            b.BillingMonth AS BillMonth,
            b.BillingMonth,
            b.UsageUnit,
            b.Amount,
            b.Amount AS WaterCharge,
            b.Amount AS TotalAmount,
            b.IssueDate,
            b.DueDate,
            b.Status,
            c.CustomerID,
            c.CustomerCode,
            c.CustomerName,
            c.HouseNo,
            c.Phone,
            mr.PreviousReading,
            mr.CurrentReading
        FROM bills b
        INNER JOIN customers c
            ON b.CustomerID = c.CustomerID
        INNER JOIN meter_readings mr
            ON b.ReadingID = mr.ReadingID
        WHERE b.BillingMonth >= ?
          AND b.BillingMonth < DATE_ADD(?, INTERVAL 1 MONTH)
        ORDER BY c.CustomerCode
        `,
        [monthStart, monthStart]
    );

    if (bills.length === 0) {
        throw new Error("ไม่พบใบแจ้งหนี้ในเดือนที่เลือก");
    }

    const pdf = await generateInvoicePDF(bills);

// แปลงข้อมูล PDF ให้เป็น Buffer ก่อนส่ง
const pdfBuffer = Buffer.from(pdf);

if (
    pdfBuffer.length < 5 ||
    pdfBuffer.subarray(0, 5).toString() !== "%PDF-"
) {
    throw new Error("ไฟล์ PDF ที่สร้างขึ้นไม่ถูกต้อง");
}

res.status(200);
res.setHeader("Content-Type", "application/pdf");
res.setHeader(
    "Content-Disposition",
    `attachment; filename="Invoice-${month}.pdf"`
);
res.setHeader("Content-Length", pdfBuffer.length);
res.end(pdfBuffer);
}


export async function getBillDetail(billId) {
    const [rows] = await pool.query(
        `
        SELECT
            b.BillID,
            CONCAT(
                'WTR',
                DATE_FORMAT(b.BillingMonth, '%y%m'),
                '-',
                b.BillID
            ) AS ReferenceNo,
            b.BillingMonth AS BillMonth,
            b.BillingMonth,
            b.UsageUnit,
            b.Amount,
            b.Amount AS WaterCharge,
            b.Amount AS TotalAmount,
            b.IssueDate,
            b.DueDate,
            b.Status,
            c.CustomerID,
            c.CustomerCode,
            c.CustomerName,
            c.HouseNo,
            c.Phone,
            mr.MeterID,
            mr.PreviousReading,
            mr.CurrentReading
        FROM bills b
        INNER JOIN customers c
            ON b.CustomerID = c.CustomerID
        INNER JOIN meter_readings mr
            ON b.ReadingID = mr.ReadingID
        WHERE b.BillID = ?
        LIMIT 1
        `,
        [billId]
    );

    if (rows.length === 0) {
        return null;
    }

    return rows[0];
}
