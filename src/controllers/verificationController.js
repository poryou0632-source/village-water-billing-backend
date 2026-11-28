
import { pool } from "../config/db.js";

import {
    getMeterImageFromGoogleDrive,
    listMeterImagesFromGoogleDrive
} from "../services/googleDriveService.js";


// =============================================
// ดึงรายการ OCR ที่รอเจ้าหน้าที่ตรวจสอบ
// GET /api/verifications/pending
// =============================================

export async function getPendingVerifications(req, res, next) {
    try {
        const [rows] = await pool.execute(`
            SELECT
                a.AttemptID,
                a.ReadingID,
                a.AttemptNo,
                a.ImagePath,
                a.GoogleDriveFileID,
                a.OCRValue,
                a.OCRConfidence,
                a.AIStatus,
                a.VerificationStatus,
                a.CreatedAt
            FROM meter_reading_attempts a
            WHERE a.VerificationStatus = 'Pending'
            ORDER BY a.CreatedAt DESC, a.AttemptID DESC
            LIMIT 100
        `);

        res.set("Cache-Control", "no-store");

        return res.json({
            success: true,
            count: rows.length,
            data: rows
        });

    } catch (error) {
        return next(error);
    }
}


// =============================================
// บันทึกค่ามิเตอร์ที่เจ้าหน้าที่ตรวจสอบแล้ว
// POST /api/verifications/:attemptId/verify
//
// คงระบบ Verification เดิม
// =============================================

export async function verifyMeterReading(req, res, next) {
    let connection;
    let transactionStarted = false;

    try {
        const attemptId = Number(req.params.attemptId);

        const {
            verifiedValue,
            verificationNote
        } = req.body;

        if (
            !Number.isSafeInteger(attemptId) ||
            attemptId <= 0
        ) {
            return res.status(400).json({
                success: false,
                message: "AttemptID ไม่ถูกต้อง"
            });
        }

        if (
            verifiedValue === undefined ||
            verifiedValue === null ||
            String(verifiedValue).trim() === "" ||
            !Number.isFinite(Number(verifiedValue)) ||
            Number(verifiedValue) < 0
        ) {
            return res.status(400).json({
                success: false,
                message: "กรุณากรอกค่ามิเตอร์ที่ตรวจสอบแล้วเป็นตัวเลขตั้งแต่ 0 ขึ้นไป"
            });
        }

        if (
            verificationNote !== undefined &&
            verificationNote !== null &&
            typeof verificationNote !== "string"
        ) {
            return res.status(400).json({
                success: false,
                message: "หมายเหตุต้องเป็นข้อความ"
            });
        }

        if (
            typeof verificationNote === "string" &&
            verificationNote.length > 500
        ) {
            return res.status(400).json({
                success: false,
                message: "หมายเหตุต้องมีความยาวไม่เกิน 500 ตัวอักษร"
            });
        }

        connection = await pool.getConnection();

        await connection.beginTransaction();
        transactionStarted = true;

        const [rows] = await connection.execute(
            `
            SELECT
                AttemptID,
                ReadingID,
                VerificationStatus
            FROM meter_reading_attempts
            WHERE AttemptID = ?
            FOR UPDATE
            `,
            [attemptId]
        );

        if (rows.length === 0) {
            await connection.rollback();
            transactionStarted = false;

            return res.status(404).json({
                success: false,
                message: "ไม่พบรายการ OCR ที่ระบุ"
            });
        }

        const attempt = rows[0];
        const readingID = attempt.ReadingID;

        if (attempt.VerificationStatus !== "Pending") {
            await connection.rollback();
            transactionStarted = false;

            return res.status(409).json({
                success: false,
                message: "รายการนี้ได้รับการตรวจสอบแล้ว"
            });
        }

        await connection.execute(
            `
            SELECT AttemptID
            FROM meter_reading_attempts
            WHERE ReadingID = ?
            FOR UPDATE
            `,
            [readingID]
        );

        await connection.execute(
            `
            UPDATE meter_reading_attempts
            SET IsSelected = 0
            WHERE ReadingID = ?
            `,
            [readingID]
        );

        const [updateResult] = await connection.execute(
            `
            UPDATE meter_reading_attempts
            SET
                VerifiedValue = ?,
                VerifiedBy = ?,
                VerifiedAt = NOW(),
                VerificationStatus = 'Verified',
                VerificationNote = ?,
                IsSelected = 1
            WHERE AttemptID = ?
              AND VerificationStatus = 'Pending'
            `,
            [
                Number(verifiedValue),
                req.user.UserID,
                verificationNote?.trim() || null,
                attemptId
            ]
        );

        if (updateResult.affectedRows !== 1) {
            throw new Error(
                "ไม่สามารถบันทึกผลตรวจสอบและเลือกภาพได้"
            );
        }

        await connection.commit();
        transactionStarted = false;

        return res.json({
            success: true,
            message: "บันทึกผลตรวจสอบและเลือกภาพมิเตอร์สำเร็จ",
            data: {
                AttemptID: attemptId,
                ReadingID: readingID,
                VerifiedValue: Number(verifiedValue),
                VerificationStatus: "Verified",
                IsSelected: 1
            }
        });

    } catch (error) {
        if (transactionStarted && connection) {
            await connection.rollback().catch(() => {});
        }

        return next(error);

    } finally {
        if (connection) {
            connection.release();
        }
    }
}


// =============================================
// ดึงภาพทั้งหมดสำหรับบันทึก Ground Truth
//
// GET /api/verifications/ground-truth
//
// ใช้โฟลเดอร์ Google Drive เป็นตัวกำหนดเดือน
// ไม่ใช้ CreatedAt
//
// จับคู่ Google Drive File ID กับ TiDB
// โดยใช้ GoogleDriveFileID
//
// แสดงเฉพาะข้อมูลที่จำเป็นสำหรับ Admin
// ไม่ส่ง OCRValue / OCRConfidence / VerifiedValue
// =============================================

export async function getGroundTruthImages(req, res, next) {
    try {
        const requestedYear = req.query.year
            ? String(req.query.year).trim()
            : undefined;

        const requestedMonth = req.query.month
            ? String(req.query.month).trim()
            : undefined;

        // 1. อ่านภาพจาก Google Drive ตามโฟลเดอร์จริง
        const driveResult = await listMeterImagesFromGoogleDrive({
            year: requestedYear,
            month: requestedMonth
        });

        const driveImages = driveResult.images || [];

        if (driveImages.length === 0) {
            res.set("Cache-Control", "no-store");

            return res.json({
                success: true,
                count: 0,
                data: [],
                months: [],
                years: [],
                message: "ไม่พบภาพในโฟลเดอร์ Google Drive ที่เลือก"
            });
        }

        // 2. สร้างรายการ File ID สำหรับจับคู่กับ TiDB
        const driveFileIds = [
            ...new Set(
                driveImages
                    .map(image => String(image.fileId || "").trim())
                    .filter(Boolean)
            )
        ];

        if (driveFileIds.length === 0) {
            return res.json({
                success: true,
                count: 0,
                data: [],
                months: [],
                years: []
            });
        }

        // 3. ค้นหารายการ Attempt ใน TiDB
        const placeholders = driveFileIds.map(() => "?").join(",");

        const [rows] = await pool.execute(
            `
            SELECT
                a.AttemptID,
                a.ReadingID,
                a.AttemptNo,
                a.GoogleDriveFileID,

                a.GroundTruthValue,
                a.GroundTruthBy,
                a.GroundTruthAt,
                a.GroundTruthNote,

                c.CustomerID,
                c.CustomerCode,
                c.CustomerName,
                c.HouseNo

            FROM meter_reading_attempts a

            LEFT JOIN meter_readings r
                ON r.ReadingID = a.ReadingID

            LEFT JOIN meters m
                ON m.MeterID = r.MeterID

            LEFT JOIN customers c
                ON c.CustomerID = m.CustomerID

            WHERE
                a.GoogleDriveFileID IS NOT NULL
                AND TRIM(a.GoogleDriveFileID) <> ''
                AND a.GoogleDriveFileID IN (${placeholders})
            `,
            driveFileIds
        );

        // 4. สร้าง Map สำหรับจับคู่ File ID กับ Attempt
        const attemptMap = new Map();

        for (const row of rows) {
            const fileId = String(
                row.GoogleDriveFileID || ""
            ).trim();

            if (fileId) {
                attemptMap.set(fileId, row);
            }
        }

        // 5. รวมข้อมูลจาก Google Drive และ TiDB
        // ใช้เดือนและปีจาก Google Drive เท่านั้น
        const data = [];

        const unmatchedImages = [];

        for (const driveImage of driveImages) {
            const fileId = String(
                driveImage.fileId || ""
            ).trim();

            const attempt = attemptMap.get(fileId);

            if (!attempt) {
                unmatchedImages.push({
                    fileId,
                    fileName: driveImage.fileName,
                    folderPath: driveImage.folderPath
                });

                continue;
            }

            data.push({
                AttemptID: attempt.AttemptID,
                ReadingID: attempt.ReadingID,
                AttemptNo: attempt.AttemptNo,

                GoogleDriveFileID: fileId,
                FileName: driveImage.fileName,

                Year: driveImage.year,
                Month: driveImage.month,

                CustomerFolder: driveImage.customerFolder,
                FolderPath: driveImage.folderPath,

                CustomerID: attempt.CustomerID,
                CustomerCode: attempt.CustomerCode,
                CustomerName: attempt.CustomerName,
                HouseNo: attempt.HouseNo,

                GroundTruthValue: attempt.GroundTruthValue,
                GroundTruthBy: attempt.GroundTruthBy,
                GroundTruthAt: attempt.GroundTruthAt,
                GroundTruthNote: attempt.GroundTruthNote,

                GroundTruthStatus:
                    attempt.GroundTruthValue !== null &&
                    attempt.GroundTruthValue !== undefined
                        ? "Reviewed"
                        : "Pending"
            });
        }

        // 6. เรียงปี เดือน และ CustomerCode
        data.sort((a, b) => {
            const yearCompare = String(a.Year).localeCompare(
                String(b.Year)
            );

            if (yearCompare !== 0) {
                return yearCompare;
            }

            const monthCompare = String(a.Month).localeCompare(
                String(b.Month)
            );

            if (monthCompare !== 0) {
                return monthCompare;
            }

            const customerCompare = String(
                a.CustomerCode || ""
            ).localeCompare(
                String(b.CustomerCode || ""),
                "th",
                { numeric: true }
            );

            if (customerCompare !== 0) {
                return customerCompare;
            }

            const readingCompare =
                Number(a.ReadingID || 0) -
                Number(b.ReadingID || 0);

            if (readingCompare !== 0) {
                return readingCompare;
            }

            const attemptCompare =
                Number(a.AttemptNo || 0) -
                Number(b.AttemptNo || 0);

            if (attemptCompare !== 0) {
                return attemptCompare;
            }

            return Number(a.AttemptID) - Number(b.AttemptID);
        });

        // 7. สรุปเดือนและปีที่มีภาพ
        const monthSet = new Set();
        const yearSet = new Set();

        for (const item of data) {
            monthSet.add(
                JSON.stringify({
                    year: item.Year,
                    month: item.Month
                })
            );

            yearSet.add(String(item.Year));
        }

        const months = [...monthSet]
            .map(value => JSON.parse(value))
            .sort((a, b) => {
                const yearCompare = a.year.localeCompare(b.year);

                if (yearCompare !== 0) {
                    return yearCompare;
                }

                return a.month.localeCompare(b.month);
            });

        const years = [...yearSet].sort();

        const reviewedCount = data.filter(
            item => item.GroundTruthStatus === "Reviewed"
        ).length;

        const pendingCount = data.length - reviewedCount;

        res.set("Cache-Control", "no-store");

        return res.json({
            success: true,

            count: data.length,

            totalDriveImages: driveImages.length,

            matchedCount: data.length,

            unmatchedCount: unmatchedImages.length,

            reviewedCount,
            pendingCount,

            years,
            months,

            data,

            // ใช้ตรวจสอบภาพที่อยู่ใน Drive
            // แต่ไม่มีรายการจับคู่ใน TiDB
            unmatchedImages

        });

    } catch (error) {
        console.error("getGroundTruthImages error:", error);
        return next(error);
    }
}


// =============================================
// บันทึก Ground Truth
//
// POST /api/verifications/:attemptId/ground-truth
//
// ไม่แก้ไขข้อมูล Verification เดิม
// ไม่แก้ไข OCRValue
// ไม่แก้ไข VerifiedValue
// ไม่แก้ไข VerificationStatus
// ไม่แก้ไข IsSelected
// ไม่แก้ไข meter_readings.Status
// =============================================

export async function saveGroundTruth(req, res, next) {
    let connection;
    let transactionStarted = false;

    try {
        const attemptId = Number(req.params.attemptId);

        const {
            groundTruthValue,
            groundTruthNote
        } = req.body;

        if (
            !Number.isSafeInteger(attemptId) ||
            attemptId <= 0
        ) {
            return res.status(400).json({
                success: false,
                message: "AttemptID ไม่ถูกต้อง"
            });
        }

        if (
            groundTruthValue === undefined ||
            groundTruthValue === null ||
            String(groundTruthValue).trim() === "" ||
            !Number.isFinite(Number(groundTruthValue)) ||
            Number(groundTruthValue) < 0
        ) {
            return res.status(400).json({
                success: false,
                message: "กรุณากรอกค่ามิเตอร์จริงเป็นตัวเลขตั้งแต่ 0 ขึ้นไป"
            });
        }

        if (
            groundTruthNote !== undefined &&
            groundTruthNote !== null &&
            typeof groundTruthNote !== "string"
        ) {
            return res.status(400).json({
                success: false,
                message: "หมายเหตุต้องเป็นข้อความ"
            });
        }

        if (
            typeof groundTruthNote === "string" &&
            groundTruthNote.length > 500
        ) {
            return res.status(400).json({
                success: false,
                message: "หมายเหตุต้องมีความยาวไม่เกิน 500 ตัวอักษร"
            });
        }

        connection = await pool.getConnection();

        await connection.beginTransaction();
        transactionStarted = true;

        const [rows] = await connection.execute(
            `
            SELECT
                AttemptID,
                ReadingID,
                GoogleDriveFileID
            FROM meter_reading_attempts
            WHERE AttemptID = ?
            FOR UPDATE
            `,
            [attemptId]
        );

        if (rows.length === 0) {
            await connection.rollback();
            transactionStarted = false;

            return res.status(404).json({
                success: false,
                message: "ไม่พบรายการภาพมิเตอร์"
            });
        }

        if (!rows[0].GoogleDriveFileID) {
            await connection.rollback();
            transactionStarted = false;

            return res.status(400).json({
                success: false,
                message: "รายการนี้ไม่มีภาพมิเตอร์สำหรับประเมิน"
            });
        }

        const [updateResult] = await connection.execute(
            `
            UPDATE meter_reading_attempts
            SET
                GroundTruthValue = ?,
                GroundTruthBy = ?,
                GroundTruthAt = NOW(),
                GroundTruthNote = ?
            WHERE AttemptID = ?
            `,
            [
                Number(groundTruthValue),
                req.user.UserID,
                groundTruthNote?.trim() || null,
                attemptId
            ]
        );

        if (updateResult.affectedRows !== 1) {
            throw new Error(
                "ไม่สามารถบันทึก Ground Truth ได้"
            );
        }

        await connection.commit();
        transactionStarted = false;

        return res.json({
            success: true,
            message: "บันทึกค่า Ground Truth สำเร็จ",
            data: {
                AttemptID: attemptId,
                ReadingID: rows[0].ReadingID,
                GroundTruthValue: Number(groundTruthValue),
                GroundTruthBy: req.user.UserID
            }
        });

    } catch (error) {
        if (transactionStarted && connection) {
            await connection.rollback().catch(() => {});
        }

        return next(error);

    } finally {
        if (connection) {
            connection.release();
        }
    }
}


// =============================================
// จัดรูปแบบตัวเลขก่อนนำไปเปรียบเทียบ
//
// 3603.000 -> 3603
// 3600.000 -> 3600
// 123.450 -> 123.45
// =============================================

function normalizeMeterValue(value) {
    if (value === null || value === undefined) {
        return null;
    }

    const number = Number(value);

    if (!Number.isFinite(number)) {
        return null;
    }

    return number
        .toFixed(3)
        .replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");
}


// =============================================
// คำนวณ Levenshtein Distance
// =============================================

function levenshteinDistance(a, b) {
    const previous = Array.from(
        { length: b.length + 1 },
        (_, index) => index
    );

    for (let i = 1; i <= a.length; i++) {
        let diagonal = previous[0];

        previous[0] = i;

        for (let j = 1; j <= b.length; j++) {
            const oldValue = previous[j];

            if (a[i - 1] === b[j - 1]) {
                previous[j] = diagonal;
            } else {
                previous[j] = Math.min(
                    previous[j] + 1,
                    previous[j - 1] + 1,
                    diagonal + 1
                );
            }

            diagonal = oldValue;
        }
    }

    return previous[b.length];
}


// =============================================
// ประเมินประสิทธิภาพ OCR จาก Ground Truth
//
// GET /api/verifications/evaluation
// =============================================

export async function getOcrEvaluation(req, res, next) {
    try {
        const [rows] = await pool.execute(`
            SELECT
                AttemptID,
                ReadingID,
                AttemptNo,

                OCRValue,
                OCRConfidence,
                AIStatus,

                GroundTruthValue,
                GroundTruthBy,
                GroundTruthAt,
                GroundTruthNote

            FROM meter_reading_attempts

            WHERE GroundTruthValue IS NOT NULL

            ORDER BY CreatedAt ASC, AttemptID ASC
        `);

        const totalAttempts = rows.length;

        let successCount = 0;
        let exactMatchCount = 0;

        let totalCharacterErrors = 0;
        let totalGroundTruthCharacters = 0;

        let cerEvaluatedCount = 0;

        const details = rows.map((row) => {
            const ocrValue = normalizeMeterValue(
                row.OCRValue
            );

            const groundTruth = normalizeMeterValue(
                row.GroundTruthValue
            );

            const isOcrSuccess = ocrValue !== null;

            let isExactMatch = false;
            let characterErrors = null;
            let cer = null;

            if (isOcrSuccess && groundTruth !== null) {
                successCount++;

                isExactMatch = (
                    ocrValue === groundTruth
                );

                if (isExactMatch) {
                    exactMatchCount++;
                }

                if (groundTruth.length > 0) {
                    characterErrors = levenshteinDistance(
                        ocrValue,
                        groundTruth
                    );

                    cer = characterErrors / groundTruth.length;

                    totalCharacterErrors += characterErrors;
                    totalGroundTruthCharacters += groundTruth.length;

                    cerEvaluatedCount++;
                }
            }

            return {
                AttemptID: row.AttemptID,
                ReadingID: row.ReadingID,
                AttemptNo: row.AttemptNo,

                OCRValue: row.OCRValue,
                GroundTruthValue: row.GroundTruthValue,

                OCRConfidence: row.OCRConfidence,
                AIStatus: row.AIStatus,

                GroundTruthBy: row.GroundTruthBy,
                GroundTruthAt: row.GroundTruthAt,
                GroundTruthNote: row.GroundTruthNote,

                IsOcrSuccess: isOcrSuccess,
                IsExactMatch: isExactMatch,

                CharacterErrors: characterErrors,

                CER: cer === null
                    ? null
                    : Number(cer.toFixed(4))
            };
        });

        const successRate = totalAttempts > 0
            ? (successCount / totalAttempts) * 100
            : null;

        const exactMatchRate = totalAttempts > 0
            ? (exactMatchCount / totalAttempts) * 100
            : null;

        const accuracyWhenSuccess = successCount > 0
            ? (exactMatchCount / successCount) * 100
            : null;

        const cerRate = totalGroundTruthCharacters > 0
            ? (
                totalCharacterErrors /
                totalGroundTruthCharacters
            ) * 100
            : null;

        return res.json({
            success: true,

            metrics: {
                totalVerifiedAttempts: totalAttempts,

                ocrSuccessCount: successCount,

                ocrFailureCount: totalAttempts - successCount,

                exactMatchCount,

                characterErrorCount: totalCharacterErrors,

                groundTruthCharacterCount: totalGroundTruthCharacters,

                cerEvaluatedCount,

                ocrSuccessRate: successRate === null
                    ? null
                    : Number(successRate.toFixed(2)),

                exactMatchRate: exactMatchRate === null
                    ? null
                    : Number(exactMatchRate.toFixed(2)),

                accuracyWhenSuccess: accuracyWhenSuccess === null
                    ? null
                    : Number(accuracyWhenSuccess.toFixed(2)),

                CER: cerRate === null
                    ? null
                    : Number(cerRate.toFixed(2))
            },

            definitions: {
                ocrSuccessRate:
                    "จำนวน Attempt ที่มีค่า OCR เป็นตัวเลข ÷ Attempt ที่มี Ground Truth ทั้งหมด × 100",

                exactMatchRate:
                    "จำนวน Attempt ที่อ่านตรงค่าจริง ÷ Attempt ที่มี Ground Truth ทั้งหมด × 100",

                accuracyWhenSuccess:
                    "จำนวน Attempt ที่อ่านตรงค่าจริง ÷ Attempt ที่ OCR อ่านสำเร็จ × 100",

                CER:
                    "จำนวนการแทรก ลบ หรือแทนที่ตัวเลข ÷ จำนวนตัวเลขในค่าจริง × 100"
            },

            data: details
        });

    } catch (error) {
        return next(error);
    }
}


// =============================================
// ส่งภาพมิเตอร์จาก Google Drive
//
// GET /api/verifications/:attemptId/image
// =============================================

export async function getVerificationImage(req, res, next) {
    try {
        const attemptId = Number(req.params.attemptId);

        if (
            !Number.isSafeInteger(attemptId) ||
            attemptId <= 0
        ) {
            return res.status(400).json({
                success: false,
                message: "AttemptID ไม่ถูกต้อง"
            });
        }

        const [rows] = await pool.execute(
            `
            SELECT GoogleDriveFileID
            FROM meter_reading_attempts
            WHERE AttemptID = ?
            LIMIT 1
            `,
            [attemptId]
        );

        if (rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "ไม่พบรายการภาพมิเตอร์"
            });
        }

        const fileId = rows[0].GoogleDriveFileID;

        if (!fileId) {
            return res.status(404).json({
                success: false,
                message: "รายการนี้ไม่มีภาพใน Google Drive"
            });
        }

        const image = await getMeterImageFromGoogleDrive(fileId);

        res.setHeader("Content-Type", image.mimeType);

        res.setHeader(
            "Content-Length",
            image.buffer.length
        );

        res.setHeader(
            "Cache-Control",
            "private, no-store"
        );

        res.setHeader(
            "X-Content-Type-Options",
            "nosniff"
        );

        return res.status(200).send(image.buffer);

    } catch (error) {
        return next(error);
    }
}
