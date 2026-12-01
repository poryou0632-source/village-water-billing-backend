
import { pool } from "../config/db.js";

// =====================================
// Helpers
// =====================================

function text(value) {
    return typeof value === "string" ? value.trim() : "";
}

function validDate(value) {
    if (
        typeof value !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value)
    ) {
        return false;
    }

    const date = new Date(`${value}T00:00:00Z`);

    return (
        !Number.isNaN(date.getTime()) &&
        date.toISOString().slice(0, 10) === value
    );
}

function numericValue(value) {
    if (value === null || value === undefined || value === "") {
        return null;
    }

    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function validId(value) {
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0;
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
                mr.MeterID AS OldMeterID,
                c.CustomerID,
                c.CustomerCode,
                c.CustomerName,
                c.HouseNo
            FROM meter_change_requests r
            INNER JOIN meter_readings mr
                ON mr.ReadingID = r.ReadingID
            INNER JOIN meters m
                ON m.MeterID = mr.MeterID
            INNER JOIN customers c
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

        const ChangeReason = text(req.body.ChangeReason);
        const ReplacementDate = text(
            req.body.ChangeDate || req.body.ReplacementDate
        );

        const OldReadingStatus = text(req.body.OldReadingStatus);

        const OldFinalReadingKnown =
            OldReadingStatus === "Readable" ||
            req.body.OldFinalReadingKnown === true ||
            req.body.OldFinalReadingKnown === 1 ||
            req.body.OldFinalReadingKnown === "1";

        const OldFinalReading = numericValue(
            req.body.OldMeterFinalReading ??
            req.body.OldFinalReading
        );

        const OldReadingNote = text(
            req.body.OldReadingNote
        );

        const NewInitialReading = numericValue(
            req.body.NewMeterStartReading ??
            req.body.NewInitialReading
        );

        // RequestedReading เป็นค่าที่ใช้กับระบบเดิม
        // หากไม่ได้ส่งมา ให้ใช้เลขเริ่มต้นมิเตอร์ใหม่
        const RequestedReading = numericValue(
            req.body.RequestedReading ??
            req.body.NewMeterStartReading ??
            req.body.NewInitialReading
        );

        const Subject = text(req.body.Subject);
        const Reason = text(req.body.Reason);
        const RequesterName = text(req.body.RequesterName);

        // ตรวจสอบข้อมูลพื้นฐาน
        if (!validId(ReadingID)) {
            return res.status(400).json({
                success: false,
                message: "รหัสรายการจดมิเตอร์ไม่ถูกต้อง"
            });
        }

        if (
            !validDate(ReplacementDate) ||
            NewInitialReading === null ||
            NewInitialReading < 0 ||
            RequestedReading === null ||
            RequestedReading < NewInitialReading
        ) {
            return res.status(400).json({
                success: false,
                message: "กรุณาตรวจสอบวันที่เปลี่ยนมิเตอร์และเลขเริ่มต้นมิเตอร์ใหม่"
            });
        }

        if (!Subject || !Reason || !RequesterName || !ChangeReason) {
            return res.status(400).json({
                success: false,
                message: "กรุณากรอกข้อมูลคำร้องให้ครบถ้วน"
            });
        }

        if (
            !["Readable", "Unreadable", "Missing"].includes(
                OldReadingStatus
            )
        ) {
            return res.status(400).json({
                success: false,
                message: "กรุณาระบุสถานะการอ่านเลขมิเตอร์เก่า"
            });
        }

        if (
            OldFinalReadingKnown &&
            (OldFinalReading === null || OldFinalReading < 0)
        ) {
            return res.status(400).json({
                success: false,
                message: "กรุณาระบุเลขมิเตอร์เก่าครั้งสุดท้ายให้ถูกต้อง"
            });
        }

        if (!OldFinalReadingKnown && OldFinalReading !== null) {
            return res.status(400).json({
                success: false,
                message: "กรณีอ่านเลขมิเตอร์เก่าไม่ได้ ให้เว้นเลขครั้งสุดท้าย"
            });
        }

        if (!OldFinalReadingKnown && !OldReadingNote) {
            return res.status(400).json({
                success: false,
                message: "กรุณาระบุเหตุผลที่ไม่สามารถอ่านเลขมิเตอร์เก่าได้"
            });
        }

        const [readingRows] = await pool.query(
            `
            SELECT
                mr.ReadingID,
                mr.PreviousReading,
                mr.ReadingMonth,
                DATE_FORMAT(mr.ReadingMonth, '%Y-%m') AS ReadingCycle,
                m.CustomerID,
                m.Status AS MeterStatus
            FROM meter_readings mr
            INNER JOIN meters m
                ON m.MeterID = mr.MeterID
            WHERE mr.ReadingID = ?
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

        const reading = readingRows[0];

        if (reading.MeterStatus !== "Active") {
            return res.status(409).json({
                success: false,
                message: "มิเตอร์นี้ไม่ได้อยู่ในสถานะ Active"
            });
        }

        // ใช้เดือนที่ TiDB จัดรูปแบบให้โดยตรง ป้องกัน timezone ทำให้เดือนคลาดเคลื่อน
        const readingMonth = String(reading.ReadingCycle || "");

        if (!readingMonth || ReplacementDate.slice(0, 7) !== readingMonth) {
            return res.status(400).json({
                success: false,
                message: "วันที่เปลี่ยนมิเตอร์ต้องอยู่ในเดือนเดียวกับรอบจดมิเตอร์"
            });
        }

        const oldPreviousReading = numericValue(
            reading.PreviousReading
        );

        if (
            OldFinalReadingKnown &&
            oldPreviousReading !== null &&
            OldFinalReading < oldPreviousReading
        ) {
            return res.status(400).json({
                success: false,
                message: "เลขมิเตอร์เก่าครั้งสุดท้ายต้องไม่น้อยกว่าเลขครั้งก่อน"
            });
        }

        const [existingRequests] = await pool.query(
            `
            SELECT RequestID, Status
            FROM meter_change_requests
            WHERE ReadingID = ?
              AND Status IN (
                  'Pending',
                  'NeedMoreInfo',
                  'Approved'
              )
            LIMIT 1
            `,
            [ReadingID]
        );

        if (existingRequests.length) {
            return res.status(409).json({
                success: false,
                message: "รายการนี้มีคำร้องที่กำลังดำเนินการหรืออนุมัติแล้ว",
                data: existingRequests[0]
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
                    RequesterName,
                    ReplacementDate,
                    OldFinalReading,
                    OldFinalReadingKnown,
                    NewInitialReading,
                    ChangeReason,
                    OldReadingStatus,
                    OldReadingNote
                )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `,
            [
                ReadingID,
                RequestedReading,
                Subject,
                Reason,
                RequesterName,
                ReplacementDate,
                OldFinalReadingKnown ? OldFinalReading : null,
                OldFinalReadingKnown ? 1 : 0,
                NewInitialReading,
                ChangeReason,
                OldReadingStatus,
                OldReadingNote || null
            ]
        );

        return res.status(201).json({
            success: true,
            message: "ส่งคำร้องเปลี่ยนมิเตอร์เรียบร้อยแล้ว",
            data: {
                RequestID: result.insertId,
                Status: "Pending",
                ChangeReason,
                ReplacementDate,
                OldReadingStatus,
                OldFinalReadingKnown,
                OldFinalReading: OldFinalReadingKnown
                    ? OldFinalReading
                    : null,
                NewInitialReading
            }
        });

    } catch (err) {
        next(err);
    }
}

// =====================================
// PATCH /api/meter-change-requests/:id/details
// บันทึกข้อมูลเพิ่มเติมหลัง Admin ขอข้อมูล
// =====================================

export async function submitMeterChangeDetails(req, res, next) {
    const requestID = Number(req.params.id);

    const ReplacementDate = text(req.body.ReplacementDate);

    const OldFinalReadingKnown =
        req.body.OldFinalReadingKnown === true ||
        req.body.OldFinalReadingKnown === 1 ||
        req.body.OldFinalReadingKnown === "1";

    const OldFinalReading = numericValue(
        req.body.OldFinalReading
    );

    const NewInitialReading =
        req.body.NewInitialReading === undefined ||
        req.body.NewInitialReading === null ||
        req.body.NewInitialReading === ""
            ? 0
            : numericValue(req.body.NewInitialReading);

    if (!validId(requestID)) {
        return res.status(400).json({
            success: false,
            message: "รหัสคำร้องไม่ถูกต้อง"
        });
    }

    if (!validDate(ReplacementDate)) {
        return res.status(400).json({
            success: false,
            message: "กรุณาระบุวันที่เปลี่ยนมิเตอร์จริงให้ถูกต้อง"
        });
    }

    if (
        NewInitialReading === null ||
        NewInitialReading < 0
    ) {
        return res.status(400).json({
            success: false,
            message: "เลขเริ่มต้นมิเตอร์ใหม่ไม่ถูกต้อง"
        });
    }

    if (
        OldFinalReadingKnown &&
        (OldFinalReading === null || OldFinalReading < 0)
    ) {
        return res.status(400).json({
            success: false,
            message: "กรุณาระบุเลขมิเตอร์เก่าครั้งสุดท้ายให้ถูกต้อง"
        });
    }

    if (!OldFinalReadingKnown && OldFinalReading !== null) {
        return res.status(400).json({
            success: false,
            message: "เมื่อไม่ทราบเลขมิเตอร์เก่า ให้เว้นช่องเลขครั้งสุดท้าย"
        });
    }

    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        const [rows] = await connection.query(
            `
            SELECT
                r.*,
                mr.PreviousReading,
                mr.ReadingMonth,
                DATE_FORMAT(mr.ReadingMonth, '%Y-%m') AS ReadingCycle
            FROM meter_change_requests r
            INNER JOIN meter_readings mr
                ON mr.ReadingID = r.ReadingID
            WHERE r.RequestID = ?
            FOR UPDATE
            `,
            [requestID]
        );

        if (!rows.length) {
            await connection.rollback();

            return res.status(404).json({
                success: false,
                message: "ไม่พบคำร้องนี้"
            });
        }

        const request = rows[0];

        if (request.Status !== "NeedMoreInfo") {
            await connection.rollback();

            return res.status(409).json({
                success: false,
                message: "คำร้องนี้ไม่ได้อยู่ในสถานะรอข้อมูลเพิ่มเติม"
            });
        }

        // เปรียบเทียบเดือนจากค่า DATE_FORMAT ของฐานข้อมูล ไม่แปลงผ่าน JavaScript Date
        const readingMonth = String(request.ReadingCycle || "");

        if (!readingMonth || ReplacementDate.slice(0, 7) !== readingMonth) {
            await connection.rollback();

            return res.status(400).json({
                success: false,
                message: "วันที่เปลี่ยนมิเตอร์ต้องอยู่ในเดือนเดียวกับรอบจดมิเตอร์"
            });
        }

        const oldPreviousReading = numericValue(
            request.PreviousReading
        );

        if (
            OldFinalReadingKnown &&
            oldPreviousReading !== null &&
            OldFinalReading < oldPreviousReading
        ) {
            await connection.rollback();

            return res.status(400).json({
                success: false,
                message: "เลขมิเตอร์เก่าครั้งสุดท้ายต้องไม่น้อยกว่าเลขครั้งก่อน"
            });
        }

        await connection.query(
            `
            UPDATE meter_change_requests
            SET
                ReplacementDate = ?,
                OldFinalReading = ?,
                OldFinalReadingKnown = ?,
                NewInitialReading = ?,
                Status = 'Pending'
            WHERE RequestID = ?
            `,
            [
                ReplacementDate,
                OldFinalReadingKnown ? OldFinalReading : null,
                OldFinalReadingKnown ? 1 : 0,
                NewInitialReading,
                requestID
            ]
        );

        await connection.commit();

        return res.json({
            success: true,
            message: "บันทึกข้อมูลเพิ่มเติมแล้ว ส่งคำร้องกลับไปให้ Admin ตรวจสอบ",
            data: {
                RequestID: requestID,
                Status: "Pending",
                ReplacementDate,
                OldFinalReadingKnown,
                OldFinalReading: OldFinalReadingKnown
                    ? OldFinalReading
                    : null,
                NewInitialReading
            }
        });

    } catch (err) {
        await connection.rollback();
        next(err);

    } finally {
        connection.release();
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

    if (!validId(requestID)) {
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
            message: "การพิจารณาต้องเป็น NeedMoreInfo, Approved หรือ Rejected"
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

    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        const [requestRows] = await connection.query(
            `
            SELECT
                r.*,
                mr.MeterID AS OldMeterID,
                mr.PreviousReading AS OldPreviousReading,
                mr.CurrentReading AS OldCurrentReading,
                mr.UsageUnit AS OldUsageUnit,
                mr.ReadingMonth,
                DATE_FORMAT(mr.ReadingMonth, '%Y-%m') AS ReadingCycle,
                DATE_FORMAT(r.ReplacementDate, '%Y-%m-%d') AS ReplacementDateFormatted,
                mr.ReadingDate,
                mr.ReaderID,
                m.CustomerID,
                m.Status AS OldMeterStatus
            FROM meter_change_requests r
            INNER JOIN meter_readings mr
                ON mr.ReadingID = r.ReadingID
            INNER JOIN meters m
                ON m.MeterID = mr.MeterID
            WHERE r.RequestID = ?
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

        // ---------------------------------
        // NeedMoreInfo / Rejected
        // ---------------------------------

        if (decision === "NeedMoreInfo" || decision === "Rejected") {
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
        }

        // ---------------------------------
        // APPROVED: ยืนยันเปลี่ยนมิเตอร์จริง
        // ---------------------------------

        if (
            !request.ReplacementDate ||
            request.NewInitialReading === null ||
            request.NewInitialReading === undefined
        ) {
            await connection.rollback();

            return res.status(400).json({
                success: false,
                message: "ข้อมูลวันที่เปลี่ยนมิเตอร์หรือเลขเริ่มต้นไม่ครบ"
            });
        }

        // วันที่และรอบเดือนถูกจัดรูปแบบจาก TiDB แล้ว จึงไม่เกิดการเลื่อนวันจาก timezone
        const replacementDate = String(request.ReplacementDateFormatted || "");
        const readingMonth = String(request.ReadingCycle || "");

        if (
            !validDate(replacementDate) ||
            !readingMonth ||
            replacementDate.slice(0, 7) !== readingMonth
        ) {
            await connection.rollback();

            return res.status(400).json({
                success: false,
                message: "วันที่เปลี่ยนมิเตอร์ต้องอยู่ในเดือนเดียวกับรอบจดมิเตอร์"
            });
        }

        if (request.NewMeterID) {
            await connection.rollback();

            return res.status(409).json({
                success: false,
                message: "คำร้องนี้มีมิเตอร์ใหม่แล้ว"
            });
        }

        if (request.OldMeterStatus !== "Active") {
            await connection.rollback();

            return res.status(409).json({
                success: false,
                message: "มิเตอร์เดิมไม่ได้อยู่ในสถานะ Active"
            });
        }

        const oldPreviousReading = numericValue(
            request.OldPreviousReading
        );

        const oldFinalReadingKnown =
            Number(request.OldFinalReadingKnown) === 1;

        const oldFinalReading = numericValue(
            request.OldFinalReading
        );

        const newInitialReading = numericValue(
            request.NewInitialReading
        );

        // เดือนที่เปลี่ยนมิเตอร์: บันทึกเลขปัจจุบันของมิเตอร์ใหม่
        // เท่ากับเลขเริ่มต้นทันที (ตามข้อกำหนดของระบบคือ 0)
        // ไม่ใช้ RequestedReading เพราะเป็นฟิลด์เดิมที่อาจมีความหมายต่างกัน
        const newCurrentReading = newInitialReading;

        if (
            newInitialReading === null ||
            newCurrentReading === null ||
            newInitialReading < 0 ||
            newCurrentReading < newInitialReading
        ) {
            await connection.rollback();

            return res.status(400).json({
                success: false,
                message: "เลขอ่านปัจจุบันต้องไม่น้อยกว่าเลขเริ่มต้นมิเตอร์ใหม่"
            });
        }

        if (
            oldFinalReadingKnown &&
            (
                oldFinalReading === null ||
                oldFinalReading < 0
            )
        ) {
            await connection.rollback();

            return res.status(400).json({
                success: false,
                message: "ระบุว่าทราบเลขมิเตอร์เดิม แต่ไม่ได้กรอกเลขครั้งสุดท้าย"
            });
        }

        if (
            oldFinalReadingKnown &&
            oldPreviousReading !== null &&
            oldFinalReading < oldPreviousReading
        ) {
            await connection.rollback();

            return res.status(400).json({
                success: false,
                message: "เลขครั้งสุดท้ายของมิเตอร์เก่าต้องไม่น้อยกว่าเลขครั้งก่อน"
            });
        }

        // ตรวจสอบบิลเดิมของลูกบ้านในเดือนนี้
        // หากมีบิลแล้ว ต้องตรวจสอบ/จัดการบิลก่อน ไม่สร้างรายการใหม่ซ้ำ
        const [billRows] = await connection.query(
            `
            SELECT b.BillID, b.Status
            FROM bills b
            WHERE b.CustomerID = ?
              AND b.BillingMonth >= STR_TO_DATE(
                    CONCAT(?, '-01'), '%Y-%m-%d'
                  )
              AND b.BillingMonth < DATE_ADD(
                    STR_TO_DATE(CONCAT(?, '-01'), '%Y-%m-%d'),
                    INTERVAL 1 MONTH
                  )
            LIMIT 1
            FOR UPDATE
            `,
            [
                request.CustomerID,
                readingMonth,
                readingMonth
            ]
        );

        if (billRows.length) {
            await connection.rollback();

            return res.status(409).json({
                success: false,
                message: "ลูกบ้านมีบิลของเดือนนี้แล้ว กรุณาตรวจสอบบิลก่อนอนุมัติเปลี่ยนมิเตอร์",
                data: billRows[0]
            });
        }

        // ตรวจสอบมิเตอร์ Active ของลูกบ้าน
        const [activeMeters] = await connection.query(
            `
            SELECT MeterID
            FROM meters
            WHERE CustomerID = ?
              AND Status = 'Active'
            FOR UPDATE
            `,
            [request.CustomerID]
        );

        if (
            activeMeters.length !== 1 ||
            String(activeMeters[0].MeterID) !== String(request.OldMeterID)
        ) {
            await connection.rollback();

            return res.status(409).json({
                success: false,
                message: "พบมิเตอร์ Active ไม่ตรงกับรายการที่กำลังเปลี่ยน กรุณาตรวจสอบข้อมูลมิเตอร์ของลูกบ้าน"
            });
        }

        // ตรวจสอบว่าไม่มีการสร้างรายการอ่านของมิเตอร์ใหม่ซ้ำ
        // ในเดือนเดียวกัน (ปกติยังไม่มี เพราะเป็น MeterID ใหม่)
        // ---------------------------------
        // 1. ปิดมิเตอร์เก่า
        // ---------------------------------

        const [deactivateResult] = await connection.query(
            `
            UPDATE meters
            SET Status = 'Inactive'
            WHERE MeterID = ?
              AND CustomerID = ?
              AND Status = 'Active'
            `,
            [
                request.OldMeterID,
                request.CustomerID
            ]
        );

        if (deactivateResult.affectedRows !== 1) {
            throw new Error("ไม่สามารถปิดมิเตอร์เก่าได้ กรุณาลองใหม่");
        }

        // ---------------------------------
        // 2. สร้างมิเตอร์ใหม่
        // ---------------------------------

        const [newMeterResult] = await connection.query(
            `
            INSERT INTO meters
                (
                    CustomerID,
                    InstallationDate,
                    Status
                )
            VALUES (?, ?, 'Active')
            `,
            [
                request.CustomerID,
                replacementDate
            ]
        );

        const newMeterID = newMeterResult.insertId;

        // ---------------------------------
        // 3. สร้างรายการอ่านมิเตอร์ใหม่
        // ---------------------------------
        // ห้าม UPDATE ReadingID เดิม
        // ข้อมูลมิเตอร์เก่าจะยังคงอยู่ตามเดิม
        //
        // UsageUnit ตรงนี้เป็นเฉพาะปริมาณของมิเตอร์ใหม่
        // Billing Service จะรวมปริมาณของมิเตอร์เก่าให้ภายหลัง
        // ---------------------------------

        const newMeterUsage =
            newCurrentReading - newInitialReading;

        const [newReadingResult] = await connection.query(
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
                    Status,
                    Remark
                )
            VALUES (
                ?, STR_TO_DATE(CONCAT(?, '-01'), '%Y-%m-%d'),
                ?, ?, ?, ?, ?, 'Confirmed', ?
            )
            `,
            [
                newMeterID,
                readingMonth,
                newInitialReading,
                newCurrentReading,
                newMeterUsage,
                `${replacementDate} 00:00:00`,
                request.ReaderID || null,
                `รายการอ่านมิเตอร์ใหม่จากการเปลี่ยนมิเตอร์ คำร้องเลขที่ ${requestID}`
            ]
        );

        const newReadingID = newReadingResult.insertId;

        // ---------------------------------
        // 4. บันทึกผลการเปลี่ยนมิเตอร์
        // ---------------------------------

        await connection.query(
            `
            UPDATE meter_change_requests
            SET
                Status = 'Approved',
                NewMeterID = ?,
                ChangeConfirmedAt = NOW(),
                ChangeConfirmedBy = ?,
                ReviewerName = ?,
                ReviewNote = ?,
                ReviewedAt = NOW()
            WHERE RequestID = ?
            `,
            [
                newMeterID,
                ReviewerName,
                ReviewerName,
                ReviewNote || null,
                requestID
            ]
        );

        await connection.commit();

        // ---------------------------------
        // ผลลัพธ์
        // ---------------------------------

        const oldUsageCanBeCalculated =
            oldFinalReadingKnown &&
            oldPreviousReading !== null;

        const oldMeterUsage = oldUsageCanBeCalculated
            ? oldFinalReading - oldPreviousReading
            : null;

        const totalUsage = oldUsageCanBeCalculated
            ? oldMeterUsage + newMeterUsage
            : null;

        return res.json({
            success: true,
            message: oldUsageCanBeCalculated
                ? "อนุมัติและบันทึกการเปลี่ยนมิเตอร์เรียบร้อยแล้ว"
                : "อนุมัติเปลี่ยนมิเตอร์แล้ว แต่ต้องระงับบิลเดือนนี้ไว้ก่อน เนื่องจากข้อมูลมิเตอร์เก่ายังไม่ครบ",
            data: {
                RequestID: requestID,
                CustomerID: request.CustomerID,

                OldMeterID: request.OldMeterID,
                NewMeterID: newMeterID,

                OldReadingID: request.ReadingID,
                NewReadingID: newReadingID,

                ReplacementDate: replacementDate,

                OldPreviousReading: oldPreviousReading,
                OldFinalReadingKnown: oldFinalReadingKnown,
                OldFinalReading: oldFinalReadingKnown
                    ? oldFinalReading
                    : null,
                OldMeterUsage: oldMeterUsage,

                NewInitialReading: newInitialReading,
                NewCurrentReading: newCurrentReading,
                NewMeterUsage: newMeterUsage,

                TotalUsage: totalUsage,

                BillingReady: oldUsageCanBeCalculated,
                BillingMessage: oldUsageCanBeCalculated
                    ? "สามารถนำปริมาณน้ำรวมของมิเตอร์เก่าและใหม่ไปคำนวณบิลได้"
                    : "พักการออกบิลเดือนนี้จนกว่าจะตรวจสอบเลขมิเตอร์เก่าได้",

                Status: "Approved"
            }
        });

    } catch (err) {
        await connection.rollback();
        next(err);

    } finally {
        connection.release();
    }
}
