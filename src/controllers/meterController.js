
import { pool } from "../config/db.js";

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
    const [rows] = await connection.query(
        `
        SELECT CurrentReading
        FROM meter_readings
        WHERE MeterID = ?
            AND ReadingMonth < ?
            AND Status = 'Confirmed'
            AND CurrentReading IS NOT NULL
        ORDER BY ReadingMonth DESC
        LIMIT 1
        `,
        [meterID, readingMonth]
    );

    return rows[0]?.CurrentReading ?? null;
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

        const reading = await getReadingWithCustomer(
            connection,
            result.insertId
        );

        await connection.commit();
        transactionStarted = false;

        res.status(201).json({
            success: true,
            data: reading,
            calculation: {
                usage: usageUnit,
                isRollover: calculation.isRollover,
                anomaly: calculation.anomaly
            }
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
    try {
        if (!isValidMeterReading(req.body.CurrentReading)) {
            return res.status(400).json({
                message: "กรุณากรอกเลขมิเตอร์ระหว่าง 0-9,999 ให้ถูกต้อง"
            });
        }

        const currentReading = Number(req.body.CurrentReading);

        const [rows] = await pool.query(
            `
            SELECT
                ReadingID,
                PreviousReading
            FROM meter_readings
            WHERE ReadingID = ?
            `,
            [req.params.id]
        );

        if (!rows.length) {
            return res.status(404).json({
                message: `Meter Reading with ID ${req.params.id} not found.`
            });
        }

        const previousReading = rows[0].PreviousReading;

        let usageUnit = null;
        let calculation = {
            isRollover: false,
            anomaly: null
        };

        if (previousReading !== null) {
            if (!isValidMeterReading(previousReading)) {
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

        await pool.query(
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
            }
        });
    } catch (err) {
        if (err.message === "เลขมิเตอร์ต้องอยู่ระหว่าง 0-9,999") {
            return res.status(400).json({
                message: err.message
            });
        }

        next(err);
    }
}

// =====================================================
// DELETE METER READING
// DELETE /api/meter-readings/:id
// =====================================================

export async function deleteMeterReading(req, res, next) {
    try {
        const [result] = await pool.query(
            "DELETE FROM meter_readings WHERE ReadingID = ?",
            [req.params.id]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({
                message: `Meter Reading with ID ${req.params.id} not found.`
            });
        }

        res.json({
            message: "Meter Reading deleted successfully."
        });
    } catch (err) {
        next(err);
    }
}
