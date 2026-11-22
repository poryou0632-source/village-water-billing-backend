
import { pool } from "../config/db.js";

const VALID_STATUSES = [
    "Pending",
    "Confirmed",
    "Rejected",
    "Historical"
];

function normalizeReadingMonth(value) {
    const month = String(value ?? "").trim();

    if (!/^\d{4}-\d{2}(-\d{2})?$/.test(month)) {
        return null;
    }

    return month.length === 7 ? `${month}-01` : month;
}

async function resolveMeterID(connection, body) {
    const suppliedMeterID = Number(body.MeterID);

    if (Number.isInteger(suppliedMeterID) && suppliedMeterID > 0) {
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

    if (!Number.isInteger(customerID) || customerID <= 0) {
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

    return rows[0] ?? null;
}

async function findPreviousConfirmedReading(connection, meterID, readingMonth) {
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

/** GET /api/meter-readings */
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

        res.json({ data: rows });
    } catch (err) {
        next(err);
    }
}

/** GET /api/meter-readings/:id */
export async function getMeterReadingById(req, res, next) {
    try {
        const reading = await getReadingWithCustomer(pool, req.params.id);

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

/**
 * POST /api/meter-readings/draft
 * Creates a pending meter reading row and returns its ReadingID before OCR.
 */
export async function createMeterReadingDraft(req, res, next) {
    const connection = await pool.getConnection();

    try {
        const readingMonth = normalizeReadingMonth(req.body.ReadingMonth);

        if (!readingMonth) {
            return res.status(400).json({
                message: "กรุณาระบุเดือนที่จดมิเตอร์ให้ถูกต้อง"
            });
        }

        await connection.beginTransaction();

        const meterID = await resolveMeterID(connection, req.body);

        if (!meterID) {
            await connection.rollback();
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

            return res.json({
                success: true,
                data: reading
            });
        }

        const previousReading = await findPreviousConfirmedReading(
            connection,
            meterID,
            readingMonth
        );

        const [result] = await connection.query(
            `
            INSERT INTO meter_readings
                (MeterID, ReadingMonth, PreviousReading, CurrentReading,
                 UsageUnit, ReadingDate, ReaderID, Status)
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

        res.status(201).json({
            success: true,
            data: reading
        });
    } catch (err) {
        await connection.rollback();
        next(err);
    } finally {
        connection.release();
    }
}

/** POST /api/meter-readings */
export async function createMeterReading(req, res, next) {
    const connection = await pool.getConnection();

    try {
        const readingMonth = normalizeReadingMonth(req.body.ReadingMonth);
        const currentReading = Number(req.body.CurrentReading);

        if (!readingMonth || !Number.isFinite(currentReading) || currentReading < 0) {
            return res.status(400).json({
                message: "กรุณาระบุเดือนและเลขมิเตอร์ให้ถูกต้อง"
            });
        }

        await connection.beginTransaction();

        const meterID = await resolveMeterID(connection, req.body);

        if (!meterID) {
            await connection.rollback();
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
            return res.status(409).json({
                message: "มีรายการจดมิเตอร์ของเดือนนี้อยู่แล้ว กรุณาใช้ ReadingID เดิม"
            });
        }

        const previousReading =
            req.body.PreviousReading !== undefined &&
            req.body.PreviousReading !== null &&
            req.body.PreviousReading !== ""
                ? Number(req.body.PreviousReading)
                : await findPreviousConfirmedReading(
                    connection,
                    meterID,
                    readingMonth
                );

        const usageUnit =
            previousReading === null
                ? null
                : Math.abs(currentReading - Number(previousReading));

        const requestedStatus = req.body.Status;
        const status = VALID_STATUSES.includes(requestedStatus)
            ? requestedStatus
            : "Pending";

        const [result] = await connection.query(
            `
            INSERT INTO meter_readings
                (MeterID, ReadingMonth, PreviousReading, CurrentReading,
                 UsageUnit, ReadingDate, ReaderID, Status)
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

        res.status(201).json({
            success: true,
            data: reading
        });
    } catch (err) {
        await connection.rollback();
        next(err);
    } finally {
        connection.release();
    }
}

/** PUT /api/meter-readings/:id */
export async function updateMeterReading(req, res, next) {
    try {
        const currentReading = Number(req.body.CurrentReading);

        if (!Number.isFinite(currentReading) || currentReading < 0) {
            return res.status(400).json({
                message: "กรุณากรอกเลขมิเตอร์ที่ถูกต้อง"
            });
        }

        const [rows] = await pool.query(
            `
            SELECT ReadingID, PreviousReading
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

        const usageUnit =
            previousReading === null
                ? null
                : Math.abs(currentReading - Number(previousReading));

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
            data: reading
        });
    } catch (err) {
        next(err);
    }
}

/** DELETE /api/meter-readings/:id */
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
