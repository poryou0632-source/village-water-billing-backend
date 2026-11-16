
import { pool } from "../config/db.js";

// =============================================
// ดึงรายการ OCR ที่รอเจ้าหน้าที่ตรวจสอบ
// =============================================

export async function getPendingVerifications(req, res, next) {
    try {

        const [deletedRows] = await pool.execute(`
            SELECT AttemptID, ReadingID, VerificationStatus
            FROM meter_reading_attempts
            WHERE AttemptID IN (300006, 330001, 330002, 330003, 330004)
        `);

        console.log("[VERIFICATION DELETED-ROW CHECK]", deletedRows);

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



/**
 * บันทึกค่ามิเตอร์ที่เจ้าหน้าที่ตรวจสอบแล้ว
 * POST /api/verifications/:attemptId/verify
 */
export async function verifyMeterReading(req, res, next) {
    const connection = await pool.getConnection();

    try {
        const attemptId = Number(req.params.attemptId);
        const { verifiedValue, verificationNote } = req.body;

        if (!Number.isSafeInteger(attemptId) || attemptId <= 0) {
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

        await connection.beginTransaction();

        const [rows] = await connection.execute(
            `SELECT AttemptID, VerificationStatus
             FROM meter_reading_attempts
             WHERE AttemptID = ?
             FOR UPDATE`,
            [attemptId]
        );

        if (rows.length === 0) {
            await connection.rollback();

            return res.status(404).json({
                success: false,
                message: "ไม่พบรายการ OCR ที่ระบุ"
            });
        }

        if (rows[0].VerificationStatus !== "Pending") {
            await connection.rollback();

            return res.status(409).json({
                success: false,
                message: "รายการนี้ได้รับการตรวจสอบแล้ว"
            });
        }

        await connection.execute(
            `UPDATE meter_reading_attempts
             SET VerifiedValue = ?,
                 VerifiedBy = ?,
                 VerifiedAt = NOW(),
                 VerificationStatus = 'Verified',
                 VerificationNote = ?
             WHERE AttemptID = ?`,
            [
                Number(verifiedValue),
                req.user.UserID,
                verificationNote?.trim() || null,
                attemptId
            ]
        );

        await connection.commit();

        return res.json({
            success: true,
            message: "บันทึกผลตรวจสอบสำเร็จ",
            data: {
                AttemptID: attemptId,
                VerifiedValue: Number(verifiedValue),
                VerificationStatus: "Verified"
            }
        });
    } catch (error) {
        await connection.rollback().catch(() => {});
        return next(error);
    } finally {
        connection.release();
    }
}


/**
 * ทำให้ตัวเลขอยู่ในรูปแบบมาตรฐานก่อนเปรียบเทียบ
 * เช่น "3603.000" -> "3603"
 */
function normalizeMeterValue(value) {
    if (value === null || value === undefined) return null;

    const number = Number(value);

    if (!Number.isFinite(number)) return null;

    return number.toFixed(3)
        .replace(/\.?0+$/, "");
}

/**
 * คำนวณ Levenshtein Distance
 * จำนวนครั้งขั้นต่ำของการแทรก ลบ หรือแทนที่ตัวอักษร
 */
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

/**
 * GET /api/verifications/evaluation
 * ประเมินทุก Attempt ที่เจ้าหน้าที่ยืนยันค่าจริงแล้ว
 */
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
                VerifiedValue,
                VerificationStatus
            FROM meter_reading_attempts
            WHERE VerificationStatus = 'Verified'
              AND VerifiedValue IS NOT NULL
            ORDER BY CreatedAt ASC, AttemptID ASC
        `);

        const totalAttempts = rows.length;

        let successCount = 0;
        let exactMatchCount = 0;
        let totalCharacterErrors = 0;
        let totalGroundTruthCharacters = 0;
        let cerEvaluatedCount = 0;

        const details = rows.map((row) => {
            const ocrValue = normalizeMeterValue(row.OCRValue);
            const groundTruth = normalizeMeterValue(row.VerifiedValue);

            // ถือว่าอ่านสำเร็จเมื่อมีค่า OCR ที่เป็นตัวเลข
            const isOcrSuccess = ocrValue !== null;

            let isExactMatch = false;
            let characterErrors = null;
            let cer = null;

            if (isOcrSuccess) {
                successCount++;

                isExactMatch = ocrValue === groundTruth;

                if (isExactMatch) {
                    exactMatchCount++;
                }

                // CER ประเมินระดับตัวเลข เฉพาะกรณีอ่านสำเร็จ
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
                VerifiedValue: row.VerifiedValue,
                OCRConfidence: row.OCRConfidence,
                AIStatus: row.AIStatus,
                IsOcrSuccess: isOcrSuccess,
                IsExactMatch: isExactMatch,
                CharacterErrors: characterErrors,
                CER: cer === null
                    ? null
                    : Number(cer.toFixed(4))
            };
        });

        const successRate = totalAttempts > 0
            ? successCount / totalAttempts * 100
            : null;

        const exactMatchRate = totalAttempts > 0
            ? exactMatchCount / totalAttempts * 100
            : null;

        const accuracyWhenSuccess = successCount > 0
            ? exactMatchCount / successCount * 100
            : null;

        const cerRate = totalGroundTruthCharacters > 0
            ? totalCharacterErrors / totalGroundTruthCharacters * 100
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
                    "จำนวน Attempt ที่มีค่า OCR เป็นตัวเลข ÷ Attempt ที่ตรวจสอบแล้วทั้งหมด × 100",
                exactMatchRate:
                    "จำนวน Attempt ที่อ่านตรงค่าจริง ÷ Attempt ที่ตรวจสอบแล้วทั้งหมด × 100",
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
// ส่งภาพมิเตอร์จาก Google Drive ให้ผู้ใช้ที่มีสิทธิ์
// GET /api/verifications/:attemptId/image
// =============================================

import {
    getMeterImageFromGoogleDrive
} from "../services/googleDriveService.js";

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
            `SELECT GoogleDriveFileID
             FROM meter_reading_attempts
             WHERE AttemptID = ?
             LIMIT 1`,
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
        res.setHeader("Content-Length", image.buffer.length);
        res.setHeader("Cache-Control", "private, no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");

        return res.status(200).send(image.buffer);

    } catch (error) {
        return next(error);
    }
}
