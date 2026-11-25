
import { pool } from "../config/db.js";

function text(value) {
    return typeof value === "string" ? value.trim() : "";
}

// =====================================
// GET /api/meter-change-requests
// =====================================

export async function listMeterChangeRequests(req, res, next) {
    try {
        const status = text(req.query.status) || "Pending";

        const allowed = [
            "Pending",
            "NeedMoreInfo",
            "Approved",
            "Rejected",
            "all"
        ];

        if (!allowed.includes(status)) {
            return res.status(400).json({
                success: false,
                message: "Invalid request status."
            });
        }

        const [rows] = await pool.query(
            `
            SELECT
                r.*,
                mr.PreviousReading,
                mr.CurrentReading,
                mr.UsageUnit,
                mr.ReadingMonth,
                mr.ReadingDate,
                mr.Status AS ReadingStatus,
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

        return res.json({
            success: true,
            data: rows
        });

    } catch (err) {
        next(err);
    }
}

// =====================================
// POST /api/meter-change-requests
// =====================================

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
            !Number.isFinite(RequestedReading) ||
            RequestedReading < 0
        ) {
            return res.status(400).json({
                success: false,
                message: "กรุณาตรวจสอบเลขมิเตอร์ที่ต้องการแก้ไข"
            });
        }

        if (!Subject || !Reason || !RequesterName) {
            return res.status(400).json({
                success: false,
                message: "กรุณากรอกหัวข้อ เหตุผล และชื่อผู้ยื่นคำร้อง"
            });
        }

        const [readingRows] = await pool.query(
            `
            SELECT ReadingID
            FROM meter_readings
            WHERE ReadingID = ?
            LIMIT 1
            `,
            [ReadingID]
        );

        if (!readingRows.length) {
            return res.status(404).json({
                success: false,
                message: "ไม่พบรายการจดมิเตอร์นี้"
            });
        }

        // ป้องกันคำร้องซ้ำที่ยังอยู่ระหว่างดำเนินการ
        const [pendingRows] = await pool.query(
            `
            SELECT RequestID, Status
            FROM meter_change_requests
            WHERE ReadingID = ?
              AND Status IN ('Pending', 'NeedMoreInfo')
            LIMIT 1
            `,
            [ReadingID]
        );

        if (pendingRows.length) {
            return res.status(409).json({
                success: false,
                message:
                    pendingRows[0].Status === "NeedMoreInfo"
                        ? "คำร้องนี้กำลังรอข้อมูลเพิ่มเติม"
                        : "รายการนี้มีคำร้องรอตรวจสอบอยู่แล้ว",
                data: pendingRows[0]
            });
        }

        const [result] = await pool.query(
            `
            INSERT INTO meter_change_requests
                (
                    ReadingID,
                    RequestedReading,
                    Subject,
                    Reason,
                    RequesterName
                )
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

        return res.status(201).json({
            success: true,
            message: "ส่งคำร้องเปลี่ยนมิเตอร์เรียบร้อยแล้ว",
            data: {
                RequestID: result.insertId,
                Status: "Pending"
            }
        });

    } catch (err) {
        next(err);
    }
}

// =====================================
// PATCH /api/meter-change-requests/:id/review
// =====================================

export async function reviewMeterChangeRequest(req, res, next) {
    const requestID = Number(req.params.id);

    const decision = text(req.body.Decision);
    const ReviewerName = text(req.body.ReviewerName);
    const ReviewNote = text(req.body.ReviewNote);

    if (!Number.isInteger(requestID) || requestID <= 0) {
        return res.status(400).json({
            success: false,
            message: "รหัสคำร้องไม่ถูกต้อง"
        });
    }

    const allowedDecisions = [
        "NeedMoreInfo",
        "Approved",
        "Rejected"
    ];

    if (!allowedDecisions.includes(decision)) {
        return res.status(400).json({
            success: false,
            message:
                "การพิจารณาต้องเป็น NeedMoreInfo, Approved หรือ Rejected"
        });
    }

    if (!ReviewerName) {
        return res.status(400).json({
            success: false,
            message: "กรุณาระบุชื่อเจ้าหน้าที่ผู้ตรวจสอบ"
        });
    }

    if (decision === "NeedMoreInfo" && !ReviewNote) {
        return res.status(400).json({
            success: false,
            message: "กรุณาระบุข้อมูลที่ต้องการให้ผู้ยื่นคำร้องเพิ่มเติม"
        });
    }

    // ยังไม่อนุญาตให้เปลี่ยนมิเตอร์จริงในขั้นตอนนี้
    // ต้องเพิ่มข้อมูลวันที่เปลี่ยนและเลขมิเตอร์เดิมก่อน
    if (decision === "Approved") {
        return res.status(409).json({
            success: false,
            message:
                "ยังไม่สามารถอนุมัติการเปลี่ยนมิเตอร์จริงได้ " +
                "กรุณาดำเนินการตรวจสอบวันที่เปลี่ยนมิเตอร์ " +
                "และเลขมิเตอร์เดิมครั้งสุดท้ายในขั้นตอนถัดไป"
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
            [requestID]
        );

        if (!requestRows.length) {
            await connection.rollback();

            return res.status(404).json({
                success: false,
                message: "ไม่พบคำร้องนี้"
            });
        }

        const request = requestRows[0];

        if (request.Status !== "Pending") {
            await connection.rollback();

            return res.status(409).json({
                success: false,
                message: "คำร้องนี้ไม่ได้อยู่ในสถานะรอตรวจสอบ"
            });
        }

        // ตรวจสอบว่ารายการจดมิเตอร์ยังมีอยู่
        const [meterRows] = await connection.query(
            `
            SELECT ReadingID
            FROM meter_readings
            WHERE ReadingID = ?
            FOR UPDATE
            `,
            [request.ReadingID]
        );

        if (!meterRows.length) {
            await connection.rollback();

            return res.status(404).json({
                success: false,
                message: "ไม่พบรายการจดมิเตอร์ที่เกี่ยวข้อง"
            });
        }

        // เปลี่ยนเฉพาะสถานะคำร้อง
        // ไม่แก้ CurrentReading, PreviousReading,
        // UsageUnit หรือ ReadingStatus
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
                requestID
            ]
        );

        await connection.commit();

        return res.json({
            success: true,
            message:
                decision === "NeedMoreInfo"
                    ? "ส่งคำร้องกลับเพื่อขอข้อมูลเพิ่มเติมแล้ว"
                    : "ปฏิเสธคำร้องเรียบร้อยแล้ว",
            data: {
                RequestID: requestID,
                Status: decision
            }
        });

    } catch (err) {
        await connection.rollback();
        next(err);

    } finally {
        connection.release();
    }
}
