import { pool } from "../config/db.js";

function text(value) {
    return typeof value === "string" ? value.trim() : "";
}

export async function listMeterChangeRequests(req, res, next) {
    try {
        const status = text(req.query.status) || "Pending";
        const allowed = ["Pending", "Approved", "Rejected", "all"];

        if (!allowed.includes(status)) {
            return res.status(400).json({
                message: "Invalid request status."
            });
        }

        const [rows] = await pool.query(
            `
            SELECT
                r.*,
                mr.PreviousReading,
                mr.CurrentReading,
                mr.MeterID AS MeterNo,
                c.CustomerCode,
                c.CustomerName,
                c.HouseNo
            FROM meter_change_requests r
            JOIN meter_readings mr
                ON mr.ReadingID = r.ReadingID
            JOIN meters m
                ON m.MeterID = mr.MeterID
            JOIN customers c
                ON c.CustomerID = m.CustomerID
            WHERE (? = 'all' OR r.Status = ?)
            ORDER BY r.CreatedAt DESC, r.RequestID DESC
            `,
            [status, status]
        );

        res.json({ data: rows });
    } catch (err) {
        next(err);
    }
}

export async function createMeterChangeRequest(req, res, next) {
    try {
        const ReadingID = Number(req.body.ReadingID);
        const RequestedReading = Number(req.body.RequestedReading);
        const Subject = text(req.body.Subject);
        const Reason = text(req.body.Reason);
        const RequesterName = text(req.body.RequesterName);

        if (
            !Number.isInteger(ReadingID) ||
            ReadingID <= 0 ||
            !Number.isFinite(RequestedReading)
        ) {
            return res.status(400).json({
                message: "กรุณาตรวจสอบเลขมิเตอร์ที่ต้องการแก้ไข"
            });
        }

        if (!Subject || !Reason || !RequesterName) {
            return res.status(400).json({
                message: "กรุณากรอกหัวข้อ เหตุผล และชื่อผู้ยื่นคำร้อง"
            });
        }

        const [readingRows] = await pool.query(
            `
            SELECT ReadingID
            FROM meter_readings
            WHERE ReadingID = ?
            `,
            [ReadingID]
        );

        if (!readingRows.length) {
            return res.status(404).json({
                message: "ไม่พบรายการจดมิเตอร์นี้"
            });
        }

        const [pendingRows] = await pool.query(
            `
            SELECT RequestID
            FROM meter_change_requests
            WHERE ReadingID = ?
                AND Status = 'Pending'
            LIMIT 1
            `,
            [ReadingID]
        );

        if (pendingRows.length) {
            return res.status(409).json({
                message: "รายการนี้มีคำร้องรอตรวจสอบอยู่แล้ว"
            });
        }

        const [result] = await pool.query(
            `
            INSERT INTO meter_change_requests
                (ReadingID, RequestedReading, Subject, Reason, RequesterName)
            VALUES (?, ?, ?, ?, ?)
            `,
            [
                ReadingID,
                RequestedReading,
                Subject,
                Reason,
                RequesterName
            ]
        );

        res.status(201).json({
            success: true,
            data: {
                RequestID: result.insertId,
                Status: "Pending"
            }
        });
    } catch (err) {
        next(err);
    }
}

export async function reviewMeterChangeRequest(req, res, next) {
    const decision = text(req.body.Decision);
    const ReviewerName = text(req.body.ReviewerName);
    const ReviewNote = text(req.body.ReviewNote);

    if (!["Approved", "Rejected"].includes(decision)) {
        return res.status(400).json({
            message: "การพิจารณาต้องเป็น Approved หรือ Rejected"
        });
    }

    if (!ReviewerName) {
        return res.status(400).json({
            message: "กรุณาระบุชื่อเจ้าหน้าที่ผู้ตรวจสอบ"
        });
    }

    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        const [requestRows] = await connection.query(
            `
            SELECT *
            FROM meter_change_requests
            WHERE RequestID = ?
            FOR UPDATE
            `,
            [req.params.id]
        );

        if (!requestRows.length) {
            await connection.rollback();
            return res.status(404).json({
                message: "ไม่พบคำร้องนี้"
            });
        }

        const request = requestRows[0];

        if (request.Status !== "Pending") {
            await connection.rollback();
            return res.status(409).json({
                message: "คำร้องนี้ได้รับการพิจารณาแล้ว"
            });
        }

        if (decision === "Approved") {
            const [meterRows] = await connection.query(
                `
                SELECT ReadingID, PreviousReading
                FROM meter_readings
                WHERE ReadingID = ?
                FOR UPDATE
                `,
                [request.ReadingID]
            );

            if (!meterRows.length) {
                await connection.rollback();
                return res.status(404).json({
                    message: "ไม่พบรายการจดมิเตอร์ที่เกี่ยวข้อง"
                });
            }

            const usage = Math.abs(
                Number(request.RequestedReading) -
                Number(meterRows[0].PreviousReading)
            );

            await connection.query(
                `
                UPDATE meter_readings
                SET
                    CurrentReading = ?,
                    UsageUnit = ?,
                    Status = 'Verified'
                WHERE ReadingID = ?
                `,
                [
                    request.RequestedReading,
                    usage,
                    request.ReadingID
                ]
            );
        }

        await connection.query(
            `
            UPDATE meter_change_requests
            SET
                Status = ?,
                ReviewerName = ?,
                ReviewNote = ?,
                ReviewedAt = NOW()
            WHERE RequestID = ?
            `,
            [
                decision,
                ReviewerName,
                ReviewNote || null,
                req.params.id
            ]
        );

        await connection.commit();

        res.json({
            success: true,
            message: "บันทึกผลการพิจารณาคำร้องแล้ว"
        });
    } catch (err) {
        await connection.rollback();
        next(err);
    } finally {
        connection.release();
    }
}