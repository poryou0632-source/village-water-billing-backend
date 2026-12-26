
import { pool } from "../config/db.js";

import { generateBills } from "../services/billingService.js";
// =====================================================
// CONFIGURATION
// =====================================================

const VALID_STATUSES = [
    "Pending",
    "Confirmed",
    "Rejected",
    "Historical"
];

// มิเตอร์แสดงค่า 0-9,999 และวนกลับไปเริ่มที่ 0
const METER_REGISTER_MAX = 9999;
const METER_REGISTER_CYCLE = 10000;

// เกณฑ์ตรวจจับมิเตอร์วนกลับ (ค่าเริ่มต้นชั่วคราว)
const ROLLOVER_PREVIOUS_MIN = 9900;
const ROLLOVER_CURRENT_MAX = 99;

// =====================================================
// METER READING CALCULATION
// =====================================================

/**
 * ตรวจสอบและคำนวณหน่วยน้ำ
 *
 * กรณีเลขเพิ่มขึ้น:
 *   Usage = Current - Previous
 *
 * กรณีเลขลดลงทั่วไป:
 *   Usage = |Current - Previous|
 *   แจ้งเตือน READING_DECREASE
 *
 * กรณีมิเตอร์วนกลับ:
 *   Usage = (10000 - Previous) + Current
 *   แจ้งเตือน METER_ROLLOVER
 */
function calculateMeterUsage(previousReading, currentReading) {
    const previous = Number(previousReading);
    const current = Number(currentReading);

    if (
        !Number.isFinite(previous) ||
        !Number.isFinite(current) ||
        previous < 0 ||
        previous > METER_REGISTER_MAX ||
        current < 0 ||
        current > METER_REGISTER_MAX
    ) {
        throw new Error("เลขมิเตอร์ต้องอยู่ระหว่าง 0-9,999");
    }

    let usage;
    let isRollover = false;
    let anomaly = null;

    if (current >= previous) {
        usage = current - previous;
    } else if (
        previous >= ROLLOVER_PREVIOUS_MIN &&
        current <= ROLLOVER_CURRENT_MAX
    ) {
        usage = (METER_REGISTER_CYCLE - previous) + current;
        isRollover = true;
        anomaly = "METER_ROLLOVER";
    } else {
        usage = Math.abs(current - previous);
        anomaly = "READING_DECREASE";
    }

    return {
        usage,
        isRollover,
        anomaly
    };
}

/**
 * สร้างข้อมูลการตรวจจับความผิดปกติจากรายการจดมิเตอร์
 * ไม่เปลี่ยนแปลงค่าหน่วยน้ำที่คำนวณได้
 */
function getReadingAnomaly(previousReading, currentReading) {
    if (
        previousReading === null ||
        previousReading === undefined ||
        currentReading === null ||
        currentReading === undefined
    ) {
        return {
            IsRollover: false,
            Anomaly: null,
            AnomalyMessage: null
        };
    }

    const result = calculateMeterUsage(
        previousReading,
        currentReading
    );

    let anomalyMessage = null;

    if (result.anomaly === "METER_ROLLOVER") {
        anomalyMessage = "ตรวจพบความเป็นไปได้ที่มิเตอร์วนกลับ กรุณาตรวจสอบ";
    } else if (result.anomaly === "READING_DECREASE") {
        anomalyMessage = "เลขมิเตอร์ครั้งนี้น้อยกว่าครั้งก่อน กรุณาตรวจสอบ";
    }

    return {
        IsRollover: result.isRollover,
        Anomaly: result.anomaly,
        AnomalyMessage: anomalyMessage
    };
}

// =====================================================
// VALIDATION
// =====================================================

function isValidMeterReading(value) {
    if (
        value === null ||
        value === undefined ||
        value === ""
    ) {
        return false;
    }

    const reading = Number(value);

    return (
        Number.isFinite(reading) &&
        reading >= 0 &&
        reading <= METER_REGISTER_MAX
    );
}

function normalizeReadingMonth(value) {
    const month = String(value ?? "").trim();

    if (!/^\d{4}-\d{2}(-\d{2})?$/.test(month)) {
        return null;
    }

    const normalized = month.length === 7
        ? `${month}-01`
        : month;

    const date = new Date(`${normalized}T00:00:00Z`);

    if (
        Number.isNaN(date.getTime()) ||
        date.toISOString().slice(0, 10) !== normalized
    ) {
        return null;
    }

    return normalized;
}

// =====================================================
// METER HELPERS
// =====================================================

async function resolveMeterID(connection, body) {
    const suppliedMeterID = Number(body.MeterID);

    if (
        Number.isInteger(suppliedMeterID) &&
        suppliedMeterID > 0
    ) {
        const [rows] = await connection.query(
            `
            SELECT MeterID
            FROM meters
            WHERE MeterID = ?
                AND Status = 'Active'
            LIMIT 1
            `,
            [suppliedMeterID]
        );

        return rows[0]?.MeterID ?? null;
    }

    const customerID = Number(body.CustomerID);

    if (
        !Number.isInteger(customerID) ||
        customerID <= 0
    ) {
        return null;
    }

    const [rows] = await connection.query(
        `
        SELECT MeterID
        FROM meters
        WHERE CustomerID = ?
            AND Status = 'Active'
        ORDER BY InstallationDate DESC, MeterID DESC
        LIMIT 1
        `,
        [customerID]
    );

    return rows[0]?.MeterID ?? null;
}

async function getReadingWithCustomer(connection, readingID) {
    const [rows] = await connection.query(
        `
        SELECT
            mr.*,
            m.CustomerID,
            m.MeterID AS MeterNo,
            c.CustomerCode,
            c.CustomerName,
            c.HouseNo
        FROM meter_readings mr
        JOIN meters m
            ON m.MeterID = mr.MeterID
        JOIN customers c
            ON c.CustomerID = m.CustomerID
        WHERE mr.ReadingID = ?
        `,
        [readingID]
    );

    const reading = rows[0] ?? null;

    if (!reading) {
        return null;
    }

    const anomalyInfo = getReadingAnomaly(
        reading.PreviousReading,
        reading.CurrentReading
    );

    return {
        ...reading,
        ...anomalyInfo
    };
}

async function findPreviousConfirmedReading(
    connection,
    meterID,
    readingMonth
) {
    // ใช้เฉพาะเดือนปฏิทินก่อนหน้าเท่านั้น ห้ามข้ามเดือนไปหาเดือนล่าสุดที่มีข้อมูล
    const [rows] = await connection.query(
        `
        SELECT CurrentReading
        FROM meter_readings
        WHERE MeterID = ?
            AND ReadingMonth = DATE_SUB(
                DATE_FORMAT(?, '%Y-%m-01'),
                INTERVAL 1 MONTH
            )
            AND Status IN ('Confirmed', 'Historical')
            AND CurrentReading IS NOT NULL
        LIMIT 1
        `,
        [meterID, readingMonth]
    );

    return rows[0]?.CurrentReading ?? null;
}

/**
 * ส่ง CurrentReading ของเดือนปัจจุบัน
 * ไปเป็น PreviousReading ของเดือนถัดไป
 *
 * อัปเดตเฉพาะรายการ Pending ที่ยังไม่มี CurrentReading
 * เพื่อป้องกันการเขียนทับข้อมูลที่เจ้าหน้าที่กรอกแล้ว
 */
async function syncNextMonthPreviousReading(
    connection,
    meterID,
    readingMonth,
    currentReading
) {
    // ล็อกแถวมิเตอร์เพื่อป้องกันการสร้างรายการเดือนถัดไปซ้ำจากคำขอที่เกิดพร้อมกัน
    const [meterRows] = await connection.query(
        `
        SELECT MeterID
        FROM meters
        WHERE MeterID = ?
        LIMIT 1
        FOR UPDATE
        `,
        [meterID]
    );

    if (!meterRows.length) {
        throw new Error(`ไม่พบ MeterID ${meterID} สำหรับสร้างรายการเดือนถัดไป`);
    }

    // ตรวจสอบว่ามีรายการของเดือนปฏิทินถัดไปแล้วหรือไม่
    const [nextRows] = await connection.query(
        `
        SELECT ReadingID, Status, CurrentReading
        FROM meter_readings
        WHERE MeterID = ?
            AND ReadingMonth = DATE_ADD(
                DATE_FORMAT(?, '%Y-%m-01'),
                INTERVAL 1 MONTH
            )
        ORDER BY ReadingID
        LIMIT 1
        FOR UPDATE
        `,
        [meterID, readingMonth]
    );

    if (nextRows.length > 0) {
        const nextReading = nextRows[0];

        // อัปเดตเฉพาะ Pending ที่ยังไม่มีเลขครั้งปัจจุบัน
        if (
            nextReading.Status === "Pending" &&
            nextReading.CurrentReading === null
        ) {
            const [updateResult] = await connection.query(
                `
                UPDATE meter_readings
                SET PreviousReading = ?
                WHERE ReadingID = ?
                    AND Status = 'Pending'
                    AND CurrentReading IS NULL
                `,
                [currentReading, nextReading.ReadingID]
            );

            console.log("[SYNC NEXT MONTH]", {
                meterID,
                readingMonth,
                currentReading,
                action: "updated-existing-pending",
                affectedRows: updateResult.affectedRows
            });

            return updateResult.affectedRows;
        }

        // มีรายการแล้วแต่ไม่ใช่ Pending ที่ว่างอยู่ ห้ามเขียนทับ
        console.log("[SYNC NEXT MONTH]", {
            meterID,
            readingMonth,
            currentReading,
            action: "skipped-existing-reading",
            nextReadingID: nextReading.ReadingID,
            nextStatus: nextReading.Status,
            nextCurrentReading: nextReading.CurrentReading
        });

        return 0;
    }

    // ยังไม่มีรายการเดือนถัดไป: สร้าง Pending ให้อัตโนมัติ
    const [insertResult] = await connection.query(
        `
        INSERT INTO meter_readings
            (
                MeterID,
                ReadingMonth,
                PreviousReading,
                CurrentReading,
                UsageUnit,
                ReadingDate,
                ReaderID,
                Status
            )
        VALUES (
            ?,
            DATE_ADD(DATE_FORMAT(?, '%Y-%m-01'), INTERVAL 1 MONTH),
            ?,
            NULL,
            NULL,
            NULL,
            NULL,
            'Pending'
        )
        `,
        [meterID, readingMonth, currentReading]
    );

    console.log("[SYNC NEXT MONTH]", {
        meterID,
        readingMonth,
        currentReading,
        action: "created-next-month-pending",
        insertId: insertResult.insertId
    });

    return insertResult.affectedRows;
}

// =====================================================
// GET ALL METER READINGS
// GET /api/meter-readings
// =====================================================

export async function getAllMeterReadings(req, res, next) {
    try {
        const [rows] = await pool.query(
            `
            SELECT
                mr.*,
                m.CustomerID,
                m.MeterID AS MeterNo,
                c.CustomerCode,
                c.CustomerName,
                c.HouseNo
            FROM meter_readings mr
            JOIN meters m
                ON m.MeterID = mr.MeterID
            JOIN customers c
                ON c.CustomerID = m.CustomerID
            ORDER BY mr.ReadingMonth DESC, c.CustomerCode
            `
        );

        const data = rows.map((reading) => ({
            ...reading,
            ...getReadingAnomaly(
                reading.PreviousReading,
                reading.CurrentReading
            )
        }));

        res.json({ data });
    } catch (err) {
        next(err);
    }
}

// =====================================================
// GET METER READING BY ID
// GET /api/meter-readings/:id
// =====================================================

export async function getMeterReadingById(req, res, next) {
    try {
        const reading = await getReadingWithCustomer(
            pool,
            req.params.id
        );

        if (!reading) {
            return res.status(404).json({
                message: `Meter Reading with ID ${req.params.id} not found.`
            });
        }

        res.json({ data: reading });
    } catch (err) {
        next(err);
    }
}

// =====================================================
// GET METER READING HISTORY BY METER ID
// GET /api/meter-readings/history/:meterId
// =====================================================

export async function getMeterReadingHistoryByMeterId(req, res, next) {
    try {
        const meterID = Number(req.params.meterId);

        if (!Number.isInteger(meterID) || meterID <= 0) {
            return res.status(400).json({
                success: false,
                message: "MeterID ไม่ถูกต้อง"
            });
        }

        const [rows] = await pool.query(
            `
            SELECT
                mr.*,
                m.CustomerID,
                m.MeterID AS MeterNo,
                c.CustomerCode,
                c.CustomerName,
                c.HouseNo
            FROM meter_readings mr
            JOIN meters m
                ON m.MeterID = mr.MeterID
            JOIN customers c
                ON c.CustomerID = m.CustomerID
            WHERE mr.MeterID = ?
            ORDER BY mr.ReadingMonth ASC, mr.ReadingID ASC
            `,
            [meterID]
        );

        const data = rows.map((reading) => {
            try {
                return {
                    ...reading,
                    ...getReadingAnomaly(
                        reading.PreviousReading,
                        reading.CurrentReading
                    )
                };
            } catch (err) {
                return {
                    ...reading,
                    IsRollover: false,
                    Anomaly: "INVALID_READING",
                    AnomalyMessage: "ข้อมูลเลขมิเตอร์ไม่ถูกต้อง กรุณาตรวจสอบ"
                };
            }
        });

        res.json({
            success: true,
            meterId: meterID,
            total: data.length,
            data
        });

    } catch (err) {
        next(err);
    }
}

// =====================================================
// CREATE METER READING DRAFT
// POST /api/meter-readings/draft
// =====================================================

export async function createMeterReadingDraft(req, res, next) {
    const connection = await pool.getConnection();

    let transactionStarted = false;

    try {
        const readingMonth = normalizeReadingMonth(
            req.body.ReadingMonth
        );

        if (!readingMonth) {
            return res.status(400).json({
                message: "กรุณาระบุเดือนที่จดมิเตอร์ให้ถูกต้อง"
            });
        }

        await connection.beginTransaction();
        transactionStarted = true;

        const meterID = await resolveMeterID(
            connection,
            req.body
        );

        if (!meterID) {
            await connection.rollback();
            transactionStarted = false;

            return res.status(404).json({
                message: "ไม่พบมิเตอร์ที่ใช้งานอยู่ของลูกบ้านนี้"
            });
        }

        const [existingRows] = await connection.query(
            `
            SELECT ReadingID
            FROM meter_readings
            WHERE MeterID = ?
                AND DATE_FORMAT(ReadingMonth, '%Y-%m') =
                    DATE_FORMAT(?, '%Y-%m')
            LIMIT 1
            `,
            [meterID, readingMonth]
        );

        if (existingRows.length) {
            const reading = await getReadingWithCustomer(
                connection,
                existingRows[0].ReadingID
            );

            await connection.commit();
            transactionStarted = false;

            return res.json({
                success: true,
                data: reading
            });
        }

        const previousReading =
            await findPreviousConfirmedReading(
                connection,
                meterID,
                readingMonth
            );

        const [result] = await connection.query(
            `
            INSERT INTO meter_readings
                (
                    MeterID,
                    ReadingMonth,
                    PreviousReading,
                    CurrentReading,
                    UsageUnit,
                    ReadingDate,
                    ReaderID,
                    Status
                )
            VALUES (?, ?, ?, NULL, NULL, NULL, ?, 'Pending')
            `,
            [
                meterID,
                readingMonth,
                previousReading,
                req.body.ReaderID ?? null
            ]
        );

        const reading = await getReadingWithCustomer(
            connection,
            result.insertId
        );

        await connection.commit();
        transactionStarted = false;

        res.status(201).json({
            success: true,
            data: reading
        });
    } catch (err) {
        if (transactionStarted) {
            await connection.rollback();
        }

        next(err);
    } finally {
        connection.release();
    }
}

// =====================================================
// CREATE METER READING
// POST /api/meter-readings
// =====================================================

export async function createMeterReading(req, res, next) {
    const connection = await pool.getConnection();

    let transactionStarted = false;

    try {
        const readingMonth = normalizeReadingMonth(
            req.body.ReadingMonth
        );

        if (
            !readingMonth ||
            !isValidMeterReading(req.body.CurrentReading)
        ) {
            return res.status(400).json({
                message: "กรุณาระบุเดือนและเลขมิเตอร์ระหว่าง 0-9,999 ให้ถูกต้อง"
            });
        }

        const currentReading = Number(req.body.CurrentReading);

        await connection.beginTransaction();
        transactionStarted = true;

        const meterID = await resolveMeterID(
            connection,
            req.body
        );

        if (!meterID) {
            await connection.rollback();
            transactionStarted = false;

            return res.status(404).json({
                message: "ไม่พบมิเตอร์ที่ใช้งานอยู่ของลูกบ้านนี้"
            });
        }

        const [existingRows] = await connection.query(
            `
            SELECT ReadingID
            FROM meter_readings
            WHERE MeterID = ?
                AND DATE_FORMAT(ReadingMonth, '%Y-%m') =
                    DATE_FORMAT(?, '%Y-%m')
            LIMIT 1
            `,
            [meterID, readingMonth]
        );

        if (existingRows.length) {
            await connection.rollback();
            transactionStarted = false;

            return res.status(409).json({
                message: "มีรายการจดมิเตอร์ของเดือนนี้อยู่แล้ว กรุณาใช้ ReadingID เดิม"
            });
        }

        let previousReading;

        if (
            req.body.PreviousReading !== undefined &&
            req.body.PreviousReading !== null &&
            req.body.PreviousReading !== ""
        ) {
            if (!isValidMeterReading(req.body.PreviousReading)) {
                await connection.rollback();
                transactionStarted = false;

                return res.status(400).json({
                    message: "เลขมิเตอร์ครั้งก่อนต้องอยู่ระหว่าง 0-9,999"
                });
            }

            previousReading = Number(req.body.PreviousReading);
        } else {
            previousReading = await findPreviousConfirmedReading(
                connection,
                meterID,
                readingMonth
            );
        }

        let usageUnit = null;
        let calculation = {
            isRollover: false,
            anomaly: null
        };

        if (previousReading !== null) {
            calculation = calculateMeterUsage(
                previousReading,
                currentReading
            );

            usageUnit = calculation.usage;
        }

        const requestedStatus = req.body.Status;

        const status = VALID_STATUSES.includes(requestedStatus)
            ? requestedStatus
            : "Pending";

        const [result] = await connection.query(
            `
            INSERT INTO meter_readings
                (
                    MeterID,
                    ReadingMonth,
                    PreviousReading,
                    CurrentReading,
                    UsageUnit,
                    ReadingDate,
                    ReaderID,
                    Status
                )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `,
            [
                meterID,
                readingMonth,
                previousReading,
                currentReading,
                usageUnit,
                req.body.ReadingDate || null,
                req.body.ReaderID ?? null,
                status
            ]
        );

        // ซิงก์เลขอ่านไปยังรายการของเดือนถัดไป
        // เฉพาะรายการที่มีสถานะ Confirmed หรือ Historical
        if (
            currentReading !== null &&
            ["Confirmed", "Historical"].includes(status)
        ) {
            await syncNextMonthPreviousReading(
                connection,
                meterID,
                readingMonth,
                currentReading
            );
        }

        const reading = await getReadingWithCustomer(
            connection,
            result.insertId
        );

        await connection.commit();
        transactionStarted = false;

        // สร้างบิลอัตโนมัติเมื่อบันทึกมิเตอร์เป็น Confirmed เท่านั้น
        let billingResult = null;

        if (status === "Confirmed") {
            try {
                const readingMonthKey = readingMonth.slice(0, 7);
                billingResult = await generateBills(readingMonthKey);

                console.log("[AUTO BILLING] สร้างบิลหลังบันทึกมิเตอร์สำเร็จ", {
                    readingMonth: readingMonthKey,
                    readingID: result.insertId,
                    billingResult
                });
            } catch (billingError) {
                console.error("[AUTO BILLING ERROR]", {
                    readingID: result.insertId,
                    readingMonth: readingMonth.slice(0, 7),
                    message: billingError.message
                });

                billingResult = {
                    success: false,
                    message: billingError.message
                };
            }
        }

        res.status(201).json({
            success: true,
            data: reading,
            calculation: {
                usage: usageUnit,
                isRollover: calculation.isRollover,
                anomaly: calculation.anomaly
            },
            billing: billingResult
        });
    } catch (err) {
        if (transactionStarted) {
            await connection.rollback();
        }

        if (err.message === "เลขมิเตอร์ต้องอยู่ระหว่าง 0-9,999") {
            return res.status(400).json({
                message: err.message
            });
        }

        next(err);
    } finally {
        connection.release();
    }
}

// =====================================================
// UPDATE METER READING
// PUT /api/meter-readings/:id
// =====================================================

export async function updateMeterReading(req, res, next) {
    const connection = await pool.getConnection();

    let transactionStarted = false;

    try {
        if (!isValidMeterReading(req.body.CurrentReading)) {
            return res.status(400).json({
                message: "กรุณากรอกเลขมิเตอร์ระหว่าง 0-9,999 ให้ถูกต้อง"
            });
        }

        const currentReading = Number(req.body.CurrentReading);

        await connection.beginTransaction();
        transactionStarted = true;

        // ดึงข้อมูลรายการเดิม พร้อมล็อกแถวระหว่างทำ Transaction
        const [rows] = await connection.query(
            `
            SELECT
                ReadingID,
                MeterID,
                ReadingMonth,
                DATE_FORMAT(ReadingMonth, '%Y-%m') AS ReadingMonthKey,
                PreviousReading
            FROM meter_readings
            WHERE ReadingID = ?
            FOR UPDATE
            `,
            [req.params.id]
        );

        if (!rows.length) {
            await connection.rollback();
            transactionStarted = false;

            return res.status(404).json({
                message: `Meter Reading with ID ${req.params.id} not found.`
            });
        }

        const meterReading = rows[0];
        const previousReading = meterReading.PreviousReading;

        let usageUnit = null;
        let calculation = {
            isRollover: false,
            anomaly: null
        };

        if (previousReading !== null) {
            if (!isValidMeterReading(previousReading)) {
                await connection.rollback();
                transactionStarted = false;

                return res.status(400).json({
                    message: "เลขมิเตอร์ครั้งก่อนในระบบไม่ถูกต้อง กรุณาตรวจสอบข้อมูล"
                });
            }

            calculation = calculateMeterUsage(
                previousReading,
                currentReading
            );

            usageUnit = calculation.usage;
        }

        // อัปเดตเลขมิเตอร์ของเดือนที่กำลังบันทึก
        await connection.query(
            `
            UPDATE meter_readings
            SET
                CurrentReading = ?,
                UsageUnit = ?,
                ReadingDate = IFNULL(ReadingDate, NOW()),
                Status = 'Confirmed',
                VerifiedAt = NOW()
            WHERE ReadingID = ?
            `,
            [
                currentReading,
                usageUnit,
                req.params.id
            ]
        );

        // อัปเดต PreviousReading ของเดือนถัดไปอัตโนมัติ
        const nextMonthUpdated = await syncNextMonthPreviousReading(
            connection,
            meterReading.MeterID,
            meterReading.ReadingMonth,
            currentReading
        );

        await connection.commit();
        transactionStarted = false;

        // สร้างบิลอัตโนมัติหลังเปลี่ยนสถานะเป็น Confirmed
        let billingResult = null;

        try {
            const readingMonthKey = meterReading.ReadingMonthKey;
            billingResult = await generateBills(readingMonthKey);

            console.log("[AUTO BILLING] สร้างบิลหลังยืนยันมิเตอร์สำเร็จ", {
                readingMonth: readingMonthKey,
                readingID: meterReading.ReadingID,
                billingResult
            });
        } catch (billingError) {
            console.error("[AUTO BILLING ERROR]", {
                readingID: meterReading.ReadingID,
                readingMonth: meterReading.ReadingMonthKey,
                message: billingError.message
            });

            billingResult = {
                success: false,
                message: billingError.message
            };
        }

        const reading = await getReadingWithCustomer(
            pool,
            req.params.id
        );

        res.json({
            success: true,
            message: "บันทึกเลขมิเตอร์เรียบร้อย",
            data: reading,
            calculation: {
                usage: usageUnit,
                isRollover: calculation.isRollover,
                anomaly: calculation.anomaly
            },
            nextMonthPreviousReadingUpdated: nextMonthUpdated > 0,
            billing: billingResult
        });

    } catch (err) {
        if (transactionStarted) {
            await connection.rollback();
        }

        if (err.message === "เลขมิเตอร์ต้องอยู่ระหว่าง 0-9,999") {
            return res.status(400).json({
                message: err.message
            });
        }

        next(err);
    } finally {
        connection.release();
    }
}

// =====================================================
// DELETE METER READING
// DELETE /api/meter-readings/:id
// =====================================================

export async function deleteMeterReading(req, res, next) {
    let connection = null;
    let transactionStarted = false;

    try {
        // 1. ตรวจสอบ ReadingID ก่อนเปิด Connection
        const readingID = Number(req.params.id);

        if (!Number.isInteger(readingID) || readingID <= 0) {
            return res.status(400).json({
                success: false,
                message: "ReadingID ไม่ถูกต้อง"
            });
        }

        // 2. เปิด Connection หลังผ่าน Validation
        connection = await pool.getConnection();

        await connection.beginTransaction();
        transactionStarted = true;

        // 3. ตรวจสอบรายการอ่านมิเตอร์และล็อกแถว
        const [readingRows] = await connection.query(
            `
            SELECT
                ReadingID,
                MeterID,
                ReadingMonth,
                Status
            FROM meter_readings
            WHERE ReadingID = ?
            LIMIT 1
            FOR UPDATE
            `,
            [readingID]
        );

        if (readingRows.length === 0) {
            await connection.rollback();
            transactionStarted = false;

            return res.status(404).json({
                success: false,
                message: `ไม่พบรายการอ่านมิเตอร์ ReadingID ${readingID}`
            });
        }

        // 4. ตรวจสอบว่ามีบิลเชื่อมโยงหรือไม่
        const [billRows] = await connection.query(
            `
            SELECT
                BillID,
                Status
            FROM bills
            WHERE ReadingID = ?
            LIMIT 1
            `,
            [readingID]
        );

        if (billRows.length > 0) {
            await connection.rollback();
            transactionStarted = false;

            return res.status(409).json({
                success: false,
                code: "METER_READING_HAS_BILL",
                message:
                    "ไม่สามารถลบรายการอ่านมิเตอร์นี้ได้ เนื่องจากมีใบแจ้งหนี้เชื่อมโยงอยู่ กรุณาตรวจสอบหรือดำเนินการแก้ไขผ่านกระบวนการจัดการบิล",
                data: {
                    ReadingID: readingID,
                    BillID: billRows[0].BillID,
                    BillStatus: billRows[0].Status
                }
            });
        }

        // 5. ลบรายการที่ไม่มีบิลเชื่อมโยง
        const [deleteResult] = await connection.query(
            `
            DELETE FROM meter_readings
            WHERE ReadingID = ?
            `,
            [readingID]
        );

        if (deleteResult.affectedRows !== 1) {
            throw new Error(
                "ไม่สามารถลบรายการอ่านมิเตอร์ได้ กรุณาลองใหม่"
            );
        }

        await connection.commit();
        transactionStarted = false;

        return res.json({
            success: true,
            message: "ลบรายการอ่านมิเตอร์เรียบร้อย",
            data: {
                ReadingID: readingID
            }
        });

    } catch (err) {
        if (transactionStarted && connection) {
            await connection.rollback();
            transactionStarted = false;
        }

        next(err);

    } finally {
        if (connection) {
            connection.release();
        }
    }
}
