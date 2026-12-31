import { pool } from "../config/db.js";
import { generateInvoicePDF } from "../utils/invoiceGenerator.js";
import QRCode from "qrcode";
import { randomBytes } from "node:crypto";

import { notifyBillChange } from "./notificationService.js";

const PRICE_PER_UNIT = 6;

// =====================================
// Helpers
// =====================================

function createPublicToken() {
    return randomBytes(32).toString("hex");
}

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

// =====================================
// METER USAGE CALCULATION
// ให้หลักการตรงกับ meterController.js
// =====================================

const METER_REGISTER_MAX = 9999;
const METER_REGISTER_CYCLE = 10000;

const ROLLOVER_PREVIOUS_MIN = 9900;
const ROLLOVER_CURRENT_MAX = 99;

function calculateUsage(previous, current) {
    if (
        previous === null ||
        current === null ||
        !Number.isFinite(previous) ||
        !Number.isFinite(current) ||
        previous < 0 ||
        previous > METER_REGISTER_MAX ||
        current < 0 ||
        current > METER_REGISTER_MAX
    ) {
        return null;
    }

    let usage;

    if (current >= previous) {
        usage = current - previous;
    } else if (
        previous >= ROLLOVER_PREVIOUS_MIN &&
        current <= ROLLOVER_CURRENT_MAX
    ) {
        usage =
            (METER_REGISTER_CYCLE - previous) + current;
    } else {
        usage = Math.abs(current - previous);
    }

    return Number(usage.toFixed(3));
}

function isValidUsage(previous, current, usage) {
    if (
        previous === null ||
        current === null ||
        usage === null ||
        !Number.isFinite(usage) ||
        usage < 0
    ) {
        return false;
    }

    const calculatedUsage = calculateUsage(
        previous,
        current
    );

    return (
        calculatedUsage !== null &&
        Math.abs(calculatedUsage - usage) <= 0.001
    );
}

// =====================================
// BILL AUTO UPDATE ELIGIBILITY
// =====================================

export function canAutoUpdateExistingBill(bill) {
    if (Number(bill.HasProtectedPayment) === 1) {
        return {
            allowed: false,
            reason: "พบ Payment ที่กำลังดำเนินการหรือยืนยันแล้ว"
        };
    }

    if (!["Unpaid", "Overdue", "NoCharge"].includes(bill.EffectiveStatus)) {
        return {
            allowed: false,
            reason: `บิลมีสถานะ ${bill.EffectiveStatus}`
        };
    }

    return {
        allowed: true,
        reason: null
    };
}

function formatLocalDate(date) {
    return [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0")
    ].join("-");
}

// =====================================
// POST /api/billing/generate
// =====================================

export async function generateBills(
    readingMonth,
    billingPool = pool,
    billChangeNotifier = notifyBillChange
) {
    validateMonth(readingMonth);

    // รอบบิลใช้เดือนเดียวกับเดือนที่จดมิเตอร์
    const billingMonth = readingMonth;

    // กันยายน 2026 เป็นเดือนตั้งต้น ไม่มีการสร้างบิล
    if (readingMonth === "2026-09") {
        return {
            success: true,
            readingMonth,
            billingMonth: null,
            created: 0,
            updated: 0,
            unchanged: 0,
            skipped: [],
            message: "เดือนตั้งต้น ไม่สร้างใบแจ้งหนี้"
        };
    }

    const readingMonthStart = `${readingMonth}-01`;
    const billingMonthStart = `${billingMonth}-01`;

    const connection = await billingPool.getConnection();

    let connectionReleased = false;
    let transactionCommitted = false;
    const pendingNotificationLogIds = [];
    let newBillNotificationsQueued = 0;

    try {
        await connection.beginTransaction();

        // ---------------------------------
        // 1. อ่านบิลที่มีอยู่แล้วในเดือนนี้
        // ---------------------------------
        const [existingBills] = await connection.query(
            `
            SELECT
                b.BillID,
                b.CustomerID,
                b.ReadingID,
                b.UsageUnit,
                b.Amount,
                b.Status,
                b.BillingMonth,

                CASE
                    WHEN b.Status = 'Unpaid'
                        AND DATE(b.DueDate) < CURDATE()
                    THEN 'Overdue'
                    ELSE b.Status
                END AS EffectiveStatus,

                EXISTS (
                    SELECT 1
                    FROM payments p
                    WHERE p.BillID = b.BillID
                    AND p.Status IN (
                        'Pending',
                        'UnderReview',
                        'Verified'
                    )
                ) AS HasProtectedPayment

            FROM bills b

            WHERE b.BillingMonth >= ?
            AND b.BillingMonth < DATE_ADD(?, INTERVAL 1 MONTH)

            FOR UPDATE
            `,
            [billingMonthStart, billingMonthStart]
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

        // ---------------------------------
        // 2. ตรวจสอบคำร้องเปลี่ยนมิเตอร์
        // ---------------------------------
        // Pending / NeedMoreInfo:
        // ระงับบิลของลูกบ้านในเดือนที่เกี่ยวข้อง
        //
        // Approved แต่ข้อมูลไม่ครบ:
        // ระงับบิลเช่นกัน
        //
        // Approved และข้อมูลครบ:
        // ตรวจสอบเลขมิเตอร์เก่าและใหม่ต่อไป
        //
        // Rejected:
        // ไม่ระงับบิลจากคำร้องนั้น
        // ---------------------------------

        const [blockedRequests] = await connection.query(
            `
            SELECT
                r.RequestID,
                r.ReadingID,
                r.Status AS RequestStatus,
                r.ReplacementDate,
                r.NewMeterID,
                r.ChangeConfirmedAt,
                m.CustomerID,
                mr.ReadingMonth

            FROM meter_change_requests r

            INNER JOIN meter_readings mr
                ON mr.ReadingID = r.ReadingID

            INNER JOIN meters m
                ON m.MeterID = mr.MeterID

            WHERE mr.ReadingMonth >= ?
              AND mr.ReadingMonth < DATE_ADD(?, INTERVAL 1 MONTH)
              AND (
                    r.Status IN ('Pending', 'NeedMoreInfo')
                    OR (
                        r.Status = 'Approved'
                        AND (
                            r.NewMeterID IS NULL
                            OR r.ReplacementDate IS NULL
                            OR r.ChangeConfirmedAt IS NULL
                        )
                    )
              )

            FOR UPDATE
            `,
            [readingMonthStart, readingMonthStart]
        );

        const blockedCustomers = new Map();

        for (const request of blockedRequests) {
            const customerID = String(request.CustomerID);

            if (!blockedCustomers.has(customerID)) {
                blockedCustomers.set(customerID, []);
            }

            blockedCustomers.get(customerID).push({
                requestID: request.RequestID,
                readingID: request.ReadingID,
                status: request.RequestStatus
            });
        }

        // ---------------------------------
        // 3. ดึงรายการอ่านมิเตอร์ที่ยืนยันแล้ว
        // ---------------------------------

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
                m.Status AS MeterStatus,

                r.RequestID AS ChangeRequestID,
                r.ReadingID AS OldReadingID,
                r.ReplacementDate,
                r.OldFinalReadingKnown,
                r.OldFinalReading,
                r.NewInitialReading,

                oldMr.MeterID AS OldMeterID,
                oldMr.PreviousReading AS OldPreviousReading,
                oldMr.CurrentReading AS OldCurrentReading,
                oldMr.UsageUnit AS OldRecordedUsage,
                oldMr.Status AS OldReadingStatus,

                oldM.CustomerID AS OldCustomerID

            FROM meter_readings mr

            INNER JOIN meters m
                ON m.MeterID = mr.MeterID

            INNER JOIN customers c
                ON c.CustomerID = m.CustomerID

            LEFT JOIN meter_change_requests r
                ON r.NewMeterID = mr.MeterID
               AND r.Status = 'Approved'
               AND r.ReplacementDate >= ?
               AND r.ReplacementDate < DATE_ADD(?, INTERVAL 1 MONTH)
               AND r.ChangeConfirmedAt IS NOT NULL

            LEFT JOIN meter_readings oldMr
                ON oldMr.ReadingID = r.ReadingID

            LEFT JOIN meters oldM
                ON oldM.MeterID = oldMr.MeterID

            WHERE mr.ReadingMonth >= ?
              AND mr.ReadingMonth < DATE_ADD(?, INTERVAL 1 MONTH)
              AND mr.Status = 'Confirmed'
              AND c.Status = 'Active'
              AND m.Status = 'Active'

            ORDER BY mr.ReadingID

            FOR UPDATE
            `,
            [
                readingMonthStart,
                readingMonthStart,
                readingMonthStart,
                readingMonthStart
            ]
        );

        // ---------------------------------
        // 4. วันที่ออกบิลและวันครบกำหนด
        // ---------------------------------

        const now = new Date();

        const issueDate = formatLocalDate(now);

        const due = new Date(
            now.getFullYear(),
            now.getMonth(),
            now.getDate() + 5
        );

        const dueDate = formatLocalDate(due);

        // ---------------------------------
        // 5. เตรียมตัวนับผลลัพธ์
        // ---------------------------------

        let created = 0;
        let updated = 0;
        let unchanged = 0;

        const skipped = [];

        // เพิ่มรายการที่มีคำร้องค้างอยู่ในผลลัพธ์
        for (const [customerID, requests] of blockedCustomers) {
            for (const request of requests) {
                skipped.push({
                    readingID: request.readingID,
                    customerID,
                    changeRequestID: request.requestID,
                    reason:
                        `ระงับการออกบิล: คำร้องเปลี่ยนมิเตอร์มีสถานะ ${request.status}`
                });
            }

            // แจ้งเตือนหากมีบิลเดิมอยู่แล้ว
            const existingCustomerBill = existingBills.find(
                bill => String(bill.CustomerID) === customerID
            );

            if (existingCustomerBill) {
                skipped.push({
                    customerID,
                    billID: existingCustomerBill.BillID,
                    reason:
                        "พบใบแจ้งหนี้เดิมของลูกบ้านที่มีคำร้องเปลี่ยนมิเตอร์ค้างอยู่ ต้องตรวจสอบบิลเดิมก่อน"
                });
            }
        }

        const seenCustomers = new Set();

        // ---------------------------------
        // 6. คำนวณและสร้างบิล
        // ---------------------------------

        for (const reading of readings) {
            const readingID = String(reading.ReadingID);
            const customerID = String(reading.CustomerID);

            // ระงับลูกบ้านที่มีคำร้องค้างอยู่
            if (blockedCustomers.has(customerID)) {
                continue;
            }

            const previous = toNumber(
                reading.PreviousReading
            );

            const current = toNumber(
                reading.CurrentReading
            );

            const recordedUsage = toNumber(
                reading.UsageUnit
            );

            const existingBill = billsByReading.get(
                readingID
            );

            let usage = null;
            let oldMeterUsage = 0;
            let newMeterUsage = 0;
            let reason = null;

            // =================================
            // CASE A: เดือนที่มีการเปลี่ยนมิเตอร์
            // =================================

            if (reading.ChangeRequestID !== null) {
                const oldFinalKnown =
                    Number(reading.OldFinalReadingKnown) === 1;

                const oldPrevious = toNumber(
                    reading.OldPreviousReading
                );

                const oldFinal = toNumber(
                    reading.OldFinalReading
                );

                const newInitial = toNumber(
                    reading.NewInitialReading
                );

                // ต้องทราบเลขครั้งสุดท้ายของมิเตอร์เก่า
                if (!oldFinalKnown || oldFinal === null) {
                    reason =
                        "ระงับบิล: ไม่ทราบเลขอ่านครั้งสุดท้ายของมิเตอร์เก่า";
                }

                else if (oldPrevious === null) {
                    reason =
                        "ระงับบิล: ไม่พบเลขอ่านครั้งก่อนของมิเตอร์เก่า";
                }

                else if (
                    String(reading.OldCustomerID) !== customerID
                ) {
                    reason =
                        "ระงับบิล: มิเตอร์เก่าและมิเตอร์ใหม่ไม่ได้เป็นของลูกบ้านรายเดียวกัน";
                }

                else if (
                    oldPrevious < 0 ||
                    oldFinal < 0
                ) {
                    reason =
                        "ระงับบิล: เลขมิเตอร์เก่าไม่ถูกต้อง";
                }

                else if (
                    newInitial === null ||
                    newInitial < 0
                ) {
                    reason =
                        "ระงับบิล: ไม่พบเลขเริ่มต้นมิเตอร์ใหม่";
                }

                else if (
                    previous === null ||
                    current === null ||
                    recordedUsage === null
                ) {
                    reason =
                        "ระงับบิล: ข้อมูลการอ่านมิเตอร์ใหม่ไม่ครบ";
                }

                else if (
                    Math.abs(previous - newInitial) > 0.001
                ) {
                    reason =
                        "ระงับบิล: เลขเริ่มต้นมิเตอร์ใหม่ไม่ตรงกับข้อมูลรายการอ่าน";
                }

                else if (
                    !isValidUsage(previous, current, recordedUsage)
                ) {
                    reason =
                        "ระงับบิล: ข้อมูลการใช้น้ำของมิเตอร์ใหม่ไม่ถูกต้อง";
                }

                else {
                    // รองรับกรณีเลขมิเตอร์เก่าหรือใหม่วนกลับ
                    oldMeterUsage = Math.abs(oldFinal - oldPrevious);
                    newMeterUsage = Math.abs(current - newInitial);

                    // รวมปริมาณน้ำจากมิเตอร์เก่าและมิเตอร์ใหม่
                    usage = oldMeterUsage + newMeterUsage;
                }
            }

            // =================================
            // CASE B: เดือนปกติ ไม่มีการเปลี่ยนมิเตอร์
            // =================================

            else {
                if (
                    !isValidUsage(
                        previous,
                        current,
                        recordedUsage
                    )
                ) {
                    reason = "ข้อมูลเลขมิเตอร์หรือปริมาณน้ำไม่ถูกต้อง";
                } else {
                    usage = calculateUsage(
                        previous,
                        current
                    );

                    newMeterUsage = usage;
                }
            }

            // ข้อมูลไม่ถูกต้อง ห้ามสร้างบิล
            if (reason) {
                skipped.push({
                    readingID: reading.ReadingID,
                    customerID: reading.CustomerID,
                    changeRequestID: reading.ChangeRequestID,
                    reason
                });

                continue;
            }

            const amount = Number(
                (usage * PRICE_PER_UNIT).toFixed(2)
            );

            // ---------------------------------
            // 7. ถ้ามีบิล ReadingID นี้แล้ว
            // ---------------------------------

            if (existingBill) {
                seenCustomers.add(customerID);

            // ตรวจสอบสิทธิ์ในการปรับยอดด้วยกฎกลาง
            const eligibility = canAutoUpdateExistingBill(existingBill);

            if (!eligibility.allowed) {
                unchanged++;

                skipped.push({
                    readingID: reading.ReadingID,
                    customerID: reading.CustomerID,
                    billID: existingBill.BillID,
                    reason: eligibility.reason
                });

                continue;
            }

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
                                        
                    const [updateResult] = await connection.query(
                        `
                        UPDATE bills
                        SET
                            UsageUnit = ?,
                            Amount = ?,
                            Status = CASE
                                WHEN ? = 0 THEN 'NoCharge'
                                WHEN Status = 'NoCharge' THEN 'Unpaid'
                                ELSE Status
                            END,
                            UpdatedAt = CURRENT_TIMESTAMP
                        WHERE BillID = ?
                            AND Status IN ('Unpaid', 'Overdue', 'NoCharge')
                            AND NOT EXISTS (
                                SELECT 1
                                FROM payments p
                                WHERE p.BillID = bills.BillID
                                AND p.Status IN ('Pending', 'UnderReview', 'Verified')
                            )
                        `,
                        [
                            usage,
                            amount,
                            amount,
                            existingBill.BillID
                        ]
                    );

                    // บันทึกประวัติเฉพาะเมื่อ UPDATE บิลสำเร็จจริง
                    if (updateResult.affectedRows === 1) {
                        const [logResult] = await connection.query(
                            `
                            INSERT INTO bill_change_logs (
                                BillID,
                                ReadingID,
                                BillingMonth,
                                OldUsageUnit,
                                NewUsageUnit,
                                OldAmount,
                                NewAmount,
                                ChangeSource,
                                ChangeReason,
                                NotificationStatus
                            )
                            VALUES (?, ?, ?, ?, ?, ?, ?, 'System', ?, 'Pending')
                            `,
                            [
                                existingBill.BillID,
                                reading.ReadingID,
                                existingBill.BillingMonth,
                                oldUsage,
                                usage,
                                oldAmount,
                                amount,
                                "ปรับยอดอัตโนมัติจากการแก้ไขข้อมูลการอ่านมิเตอร์"
                            ]
                        );

                        pendingNotificationLogIds.push(logResult.insertId);
                        updated++;
                    } else {
                        unchanged++;

                        skipped.push({
                            readingID: reading.ReadingID,
                            customerID: reading.CustomerID,
                            billID: existingBill.BillID,
                            reason: "ไม่สามารถปรับปรุงบิลได้ เนื่องจากสถานะบิลเปลี่ยนแปลง"
                        });
                    }

                } else {
                    unchanged++;
                }

                continue;
            }

            // ---------------------------------
            // 8. ป้องกันบิลซ้ำของลูกบ้าน
            // ---------------------------------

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

            // ---------------------------------
            // 9. สร้างบิลใหม่
            // ---------------------------------
            const publicToken = createPublicToken();

            // ถ้ายอดค่าน้ำเป็น 0 ให้กำหนดสถานะ NoCharge
            // หากมียอดค่าน้ำมากกว่า 0 ให้กำหนดสถานะ Unpaid
            const billStatus = amount === 0 ? "NoCharge" : "Unpaid";

            const [billInsertResult] = await connection.query(
                `
                INSERT INTO bills (
                    CustomerID,
                    ReadingID,
                    BillingMonth,
                    UsageUnit,
                    Amount,
                    IssueDate,
                    DueDate,
                    Status,
                    PublicToken
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                `,
                [
                    reading.CustomerID,
                    reading.ReadingID,
                    billingMonthStart,
                    usage,
                    amount,
                    issueDate,
                    dueDate,
                    billStatus,
                    publicToken
                ]
            );

            const newBillID = billInsertResult.insertId;

            if (!newBillID) {
                throw new Error(
                    `ไม่สามารถอ่าน BillID ของบิลใหม่สำหรับ ReadingID ${reading.ReadingID} ได้`
                );
            }

            // สร้างคิวแจ้งเตือนพร้อมบิล ภายใน Transaction เดียวกัน
            // Scheduler จะเป็นผู้ส่ง LINE หลังจาก Transaction นี้ Commit แล้ว
            await connection.query(
                `
                INSERT INTO bill_notification_logs (
                    BillID,
                    NotificationStatus
                )
                VALUES (?, 'Pending')
                `,
                [newBillID]
            );

            newBillNotificationsQueued++;

            // เพิ่มตัวนับจำนวนบิลที่สร้างสำเร็จ
            created++;

            // ป้องกันการสร้างบิลซ้ำให้ลูกบ้านคนเดิมในรอบนี้
            customersWithBills.add(customerID);
            seenCustomers.add(customerID);
        }

        await connection.commit();
        transactionCommitted = true;

        // ปิด Database Connection ก่อนส่ง LINE
        connection.release();
        connectionReleased = true;

        // ส่ง LINE หลัง Transaction สำเร็จเท่านั้น
        const notificationResults = await Promise.all(
            pendingNotificationLogIds.map(async (logId) => {
                try {
                    return await billChangeNotifier(logId);
                } catch (error) {
                    console.error(
                        `[BILL CHANGE NOTIFICATION] LogID ${logId}:`,
                        error.message
                    );

                    return {
                        success: false,
                        status: "Failed",
                        logId,
                        error: error.message
                    };
                }
            })
        );

        const notificationSummary = {
            total: notificationResults.length,
            sent: notificationResults.filter(
                item => item.status === "Sent"
            ).length,
            failed: notificationResults.filter(
                item => item.status === "Failed"
            ).length,
            notRequired: notificationResults.filter(
                item => item.status === "NotRequired"
            ).length
        };

        return {
            success: true,
            readingMonth,
            billingMonth,
            pricePerUnit: PRICE_PER_UNIT,
            created,
            updated,
            unchanged,
            newBillNotificationsQueued,
            skippedCount: skipped.length,
            skipped,
            notificationSummary
        };
        } catch (err) {
            // Rollback เฉพาะกรณีที่ Transaction ยังไม่ Commit
            if (!transactionCommitted) {
                await connection.rollback();
            }

            if (err.code === "ER_DUP_ENTRY") {
                throw new Error(
                    "พบข้อมูลบิลซ้ำ กรุณาตรวจสอบ ReadingID และบิลของเดือนนี้"
                );
            }

            throw err;

        } finally {
            // Release เฉพาะกรณีที่ยังไม่ได้ Release
            if (!connectionReleased) {
                connection.release();
            }
        }
    }

// =====================================
// GET /api/billing/export/pdf
// =====================================

export async function exportBillingPDF(month, res) {
    validateMonth(month);

    const frontendUrl = process.env.FRONTEND_PUBLIC_URL?.trim();

    if (!frontendUrl) {
        throw new Error(
            "ไม่พบ FRONTEND_PUBLIC_URL ใน Backend .env"
        );
    }

    let baseUrl;

    try {
        baseUrl = new URL(frontendUrl);
    } catch {
        throw new Error(
            "FRONTEND_PUBLIC_URL ไม่ใช่ URL ที่ถูกต้อง"
        );
    }

    if (!["http:", "https:"].includes(baseUrl.protocol)) {
        throw new Error(
            "FRONTEND_PUBLIC_URL ต้องเป็น HTTP หรือ HTTPS"
        );
    }

    const monthStart = `${month}-01`;

    // =====================================
    // 1. ดึงข้อมูลบิลประจำเดือน
    // =====================================

    const [bills] = await pool.query(
        `
        SELECT
            b.BillID,
            b.PublicToken,

            CONCAT(
                'WTR',
                DATE_FORMAT(b.BillingMonth, '%y%m'),
                '-',
                b.BillID
            ) AS ReferenceNo,

            DATE_FORMAT(b.BillingMonth, '%Y-%m-%d') AS BillMonth,
            DATE_FORMAT(b.BillingMonth, '%Y-%m-%d') AS BillingMonth,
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

            mr.PreviousReading,
            mr.CurrentReading,
            mr.UsageUnit AS NewMeterUsage,

            r.RequestID AS ChangeRequestID,
            r.ReplacementDate,
            r.OldFinalReadingKnown,
            r.OldFinalReading,
            r.NewInitialReading,

            oldMr.CurrentReading AS OldPreviousReading,

            CASE
                WHEN r.RequestID IS NOT NULL
                AND r.OldFinalReadingKnown = 1
                AND r.OldFinalReading IS NOT NULL
                AND oldMr.CurrentReading IS NOT NULL
                THEN ABS(
                    r.OldFinalReading - oldMr.CurrentReading
                )
                ELSE NULL
            END AS OldMeterUsage,

            CASE
                WHEN r.RequestID IS NOT NULL THEN 1
                ELSE 0
            END AS IsMeterReplacement

        FROM bills b

        INNER JOIN customers c
            ON b.CustomerID = c.CustomerID

        INNER JOIN meter_readings mr
            ON b.ReadingID = mr.ReadingID

        LEFT JOIN meter_change_requests r
            ON r.NewMeterID = mr.MeterID
           AND r.Status = 'Approved'
           AND r.ReplacementDate >= DATE_FORMAT(
                mr.ReadingMonth,
                '%Y-%m-01'
           )
           AND r.ReplacementDate < DATE_ADD(
                DATE_FORMAT(
                    mr.ReadingMonth,
                    '%Y-%m-01'
                ),
                INTERVAL 1 MONTH
           )
           AND r.ChangeConfirmedAt IS NOT NULL

        LEFT JOIN meter_readings oldMr
            ON oldMr.ReadingID = r.ReadingID

        WHERE b.BillingMonth >= ?
          AND b.BillingMonth < DATE_ADD(
                ?,
                INTERVAL 1 MONTH
          )

        ORDER BY c.CustomerCode
        `,
        [monthStart, monthStart]
    );

    if (bills.length === 0) {
        throw new Error(
            "ไม่พบใบแจ้งหนี้ในเดือนที่เลือก"
        );
    }

    // =====================================
    // 2. สร้าง PublicToken ให้บิลเก่า
    // =====================================

    for (const bill of bills) {
        if (!bill.PublicToken) {
            const publicToken = createPublicToken();

            await pool.query(
                `
                UPDATE bills
                SET PublicToken = ?
                WHERE BillID = ?
                  AND PublicToken IS NULL
                `,
                [
                    publicToken,
                    bill.BillID
                ]
            );

            // อ่าน Token กลับจากฐานข้อมูล
            // เพื่อรองรับกรณีมีการ Export พร้อมกัน
            const [tokenRows] = await pool.query(
                `
                SELECT PublicToken
                FROM bills
                WHERE BillID = ?
                LIMIT 1
                `,
                [bill.BillID]
            );

            if (
                tokenRows.length === 0 ||
                !tokenRows[0].PublicToken
            ) {
                throw new Error(
                    `ไม่สามารถสร้าง PublicToken สำหรับบิล ${bill.BillID} ได้`
                );
            }

            bill.PublicToken = tokenRows[0].PublicToken;
        }
    }

    // =====================================
    // 3. สร้าง QR สำหรับเปิดรายละเอียดบิล
    // =====================================

    const billsWithQR = await Promise.all(
        bills.map(async (bill) => {
            if (!bill.PublicToken) {
                throw new Error(
                    `บิล ${bill.BillID} ไม่มี PublicToken`
                );
            }

            const billUrl = new URL(baseUrl.toString());

            // หน้า Public Bill ต้อง Login ก่อน
            // Backend จะตรวจสอบ CustomerID ก่อนส่งรายละเอียดบิล
            billUrl.searchParams.set(
                "page",
                "public-bill"
            );

            // ใช้ Token แทน BillID
            billUrl.searchParams.set(
                "token",
                bill.PublicToken
            );

            const qrDataUrl = await QRCode.toDataURL(
                billUrl.toString(),
                {
                    type: "image/png",
                    width: 300,
                    margin: 1,
                    errorCorrectionLevel: "M"
                }
            );

            return {
                ...bill,
                BillQrDataUrl: qrDataUrl
            };
        })
    );

    // =====================================
    // 4. สร้างไฟล์ PDF
    // =====================================

    const pdf = await generateInvoicePDF(billsWithQR);

    const pdfBuffer = Buffer.from(pdf);

    if (
        pdfBuffer.length < 5 ||
        pdfBuffer.subarray(0, 5).toString() !== "%PDF-"
    ) {
        throw new Error(
            "ไฟล์ PDF ที่สร้างขึ้นไม่ถูกต้อง"
        );
    }

    // =====================================
    // 5. ส่งไฟล์ PDF กลับ
    // =====================================

    res.status(200);

    res.setHeader(
        "Content-Type",
        "application/pdf"
    );

    res.setHeader(
        "Content-Disposition",
        `attachment; filename="Invoice-${month}.pdf"`
    );

    res.setHeader(
        "Content-Length",
        pdfBuffer.length
    );

    res.end(pdfBuffer);
}

// =====================================
// GET /api/billing/:id
// =====================================

export async function getBillDetail(billId, customerId) {
    const [rows] = await pool.query(
        `
        SELECT
            b.BillID,
            b.PublicToken,

            CONCAT(
                'WTR',
                DATE_FORMAT(b.BillingMonth, '%y%m'),
                '-',
                b.BillID
            ) AS ReferenceNo,

            DATE_FORMAT(b.BillingMonth, '%Y-%m-%d') AS BillMonth,
            DATE_FORMAT(b.BillingMonth, '%Y-%m-%d') AS BillingMonth,
            b.UsageUnit,
            b.Amount,
            b.Amount AS WaterCharge,
            b.Amount AS TotalAmount,
            b.IssueDate,
            b.DueDate,
            CASE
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
            END AS Status,

            c.CustomerID,
            c.CustomerCode,
            c.CustomerName,
            c.HouseNo,
            c.Phone,

            mr.MeterID,
            mr.PreviousReading,
            mr.CurrentReading,
            mr.UsageUnit AS NewMeterUsage,

            r.RequestID AS ChangeRequestID,
            r.ReplacementDate,
            r.OldFinalReadingKnown,
            r.OldFinalReading,
            r.NewInitialReading,

            oldMr.CurrentReading AS OldPreviousReading,

            CASE
                WHEN r.RequestID IS NOT NULL
                AND r.OldFinalReadingKnown = 1
                AND r.OldFinalReading IS NOT NULL
                AND oldMr.CurrentReading IS NOT NULL
                THEN ABS(
                    r.OldFinalReading - oldMr.CurrentReading
                )
                ELSE NULL
            END AS OldMeterUsage,

            CASE
                WHEN r.RequestID IS NOT NULL THEN 1
                ELSE 0
            END AS IsMeterReplacement

        FROM bills b

        INNER JOIN customers c
            ON b.CustomerID = c.CustomerID

        INNER JOIN meter_readings mr
            ON b.ReadingID = mr.ReadingID

        LEFT JOIN meter_change_requests r
            ON r.NewMeterID = mr.MeterID
           AND r.Status = 'Approved'
           AND r.ReplacementDate >= DATE_FORMAT(
                mr.ReadingMonth,
                '%Y-%m-01'
           )
           AND r.ReplacementDate < DATE_ADD(
                DATE_FORMAT(
                    mr.ReadingMonth,
                    '%Y-%m-01'
                ),
                INTERVAL 1 MONTH
           )
           AND r.ChangeConfirmedAt IS NOT NULL

        LEFT JOIN meter_readings oldMr
            ON oldMr.ReadingID = r.ReadingID

        WHERE b.BillID = ?
          AND (? IS NULL OR b.CustomerID = ?)

        LIMIT 1
        `,
        [billId, customerId, customerId]
    );

    if (rows.length === 0) {
        return null;
    }

    return rows[0];
}

// =====================================
// GET /api/billing/public/:token
// ดูรายละเอียดบิลผ่าน PublicToken
// ไม่ต้อง Login
// =====================================

export async function getPublicBillDetail(token, customerId) {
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

            DATE_FORMAT(b.BillingMonth, '%Y-%m-%d') AS BillMonth,
            b.UsageUnit,
            b.Amount,
            b.IssueDate,
            b.DueDate,
           CASE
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
            END AS Status,

            c.CustomerCode,
            c.CustomerName,
            c.HouseNo,

            mr.PreviousReading,
            mr.CurrentReading

        FROM bills b

        INNER JOIN customers c
            ON b.CustomerID = c.CustomerID

        INNER JOIN meter_readings mr
            ON b.ReadingID = mr.ReadingID

        WHERE b.PublicToken = ?
          AND b.CustomerID = ?

        LIMIT 1
        `,
        [token, customerId]
    );

    if (rows.length === 0) {
        return null;
    }

    return rows[0];
}

export async function backfillMissingPublicTokens() {
    const [bills] = await pool.query(`
        SELECT BillID
        FROM bills
        WHERE PublicToken IS NULL
        ORDER BY BillID
    `);

    let updated = 0;

    for (const bill of bills) {
        const token = randomBytes(32).toString("hex");

        const [result] = await pool.query(
            `
            UPDATE bills
            SET PublicToken = ?
            WHERE BillID = ?
              AND PublicToken IS NULL
            `,
            [token, bill.BillID]
        );

        updated += result.affectedRows;
    }

    console.log(
        `[PUBLIC TOKEN] Updated ${updated} of ${bills.length} bills`
    );

    return {
        total: bills.length,
        updated
    };
}