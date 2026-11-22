
import { uploadMeterImageToGoogleDrive } from "../services/googleDriveService.js";
import { pool } from "../config/db.js";
import { runPythonMeterOCR } from "../services/pythonOcrService.js";
import fs from "fs/promises";
import os from "os";
import path from "path";

// ============================================================
// CONFIGURATION
// ============================================================

const METER_IMAGE_DIR = path.resolve(
    process.cwd(),
    "uploads",
    "meter-readings"
);

const MAX_OCR_ATTEMPTS = 3;

// ============================================================
// OCR QUOTA
// ============================================================

/**
 * ตรวจสอบและจองโควตา OCR แบบ Atomic
 *
 * - จำกัดสูงสุด 3 ครั้งต่อ ReadingID
 * - ใช้ Transaction และ SELECT FOR UPDATE
 * - ป้องกันการเรียก OCR พร้อมกันจนเกินโควตา
 * - ไม่อ้างอิงประวัติ meter_reading_attempts เดิม
 * - เมื่อจองสำเร็จแล้ว แม้ OCR ล้มเหลวก็ยังนับ 1 ครั้ง
 */
async function reserveMeterOCRQuota(readingId) {
    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        // สร้างแถวโควตาหากยังไม่มี
        await connection.query(
            `
            INSERT IGNORE INTO meter_ocr_quotas
                (ReadingID, AttemptCount)
            VALUES (?, 0)
            `,
            [readingId]
        );

        // ล็อกแถวระหว่างตรวจสอบและเพิ่มจำนวนครั้ง
        const [rows] = await connection.query(
            `
            SELECT AttemptCount
            FROM meter_ocr_quotas
            WHERE ReadingID = ?
            FOR UPDATE
            `,
            [readingId]
        );

        const attemptCount = Number(
            rows[0]?.AttemptCount ?? 0
        );

        // ใช้สิทธิ์ครบแล้ว
        if (attemptCount >= MAX_OCR_ATTEMPTS) {
            await connection.rollback();

            return {
                allowed: false,
                readingId,
                attemptCount,
                maxAttempts: MAX_OCR_ATTEMPTS,
                remainingAttempts: 0,
                canManualEntry: true
            };
        }

        // เพิ่มจำนวนครั้งที่ใช้
        const nextAttemptCount = attemptCount + 1;

        await connection.query(
            `
            UPDATE meter_ocr_quotas
            SET
                AttemptCount = ?,
                LastAttemptAt = NOW()
            WHERE ReadingID = ?
            `,
            [nextAttemptCount, readingId]
        );

        await connection.commit();

        return {
            allowed: true,
            readingId,
            attemptCount: nextAttemptCount,
            maxAttempts: MAX_OCR_ATTEMPTS,
            remainingAttempts:
                MAX_OCR_ATTEMPTS - nextAttemptCount,
            canManualEntry: false
        };

    } catch (error) {
        try {
            await connection.rollback();
        } catch (rollbackError) {
            console.error(
                "OCR quota rollback error:",
                rollbackError
            );
        }

        throw error;

    } finally {
        connection.release();
    }
}

/**
 * อ่านสถานะโควตา OCR
 *
 * หากยังไม่มีแถวใน meter_ocr_quotas
 * ให้ถือว่าใช้ไป 0 ครั้ง
 */
export async function getMeterOCRQuota(req, res, next) {
    try {
        const readingId = Number(req.params.readingId);

        if (
            !Number.isInteger(readingId) ||
            readingId <= 0
        ) {
            return res.status(400).json({
                success: false,
                message: "ReadingID ไม่ถูกต้อง"
            });
        }

        // ตรวจสอบว่า ReadingID มีอยู่จริง
        // และอ่านโควตาถ้ามี
        const [rows] = await pool.query(
            `
            SELECT
                mr.ReadingID,
                COALESCE(q.AttemptCount, 0) AS AttemptCount
            FROM meter_readings mr
            LEFT JOIN meter_ocr_quotas q
                ON q.ReadingID = mr.ReadingID
            WHERE mr.ReadingID = ?
            LIMIT 1
            `,
            [readingId]
        );

        if (!rows.length) {
            return res.status(404).json({
                success: false,
                message: "ไม่พบรายการจดมิเตอร์นี้"
            });
        }

        const attemptCount = Number(
            rows[0].AttemptCount ?? 0
        );

        return res.json({
            success: true,
            data: {
                readingId: Number(rows[0].ReadingID),
                attemptCount,
                maxAttempts: MAX_OCR_ATTEMPTS,
                remainingAttempts: Math.max(
                    0,
                    MAX_OCR_ATTEMPTS - attemptCount
                ),
                canManualEntry:
                    attemptCount >= MAX_OCR_ATTEMPTS
            }
        });

    } catch (error) {
        return next(error);
    }
}

// ============================================================
// ตรวจสอบ Duplicate Attempt
// ============================================================

function isDuplicateAttemptError(err) {
    return (
        err?.code === "ER_DUP_ENTRY" ||
        err?.errno === 1062 ||
        String(err?.message || "").includes(
            "meter_reading_attempts.uq_reading_attempt"
        )
    );
}

// ============================================================
// หา AttemptNo ถัดไป
// ============================================================

async function getNextAttemptNo(readingId) {
    const [rows] = await pool.query(
        `
        SELECT
            COALESCE(MAX(AttemptNo), 0) + 1 AS NextAttemptNo
        FROM meter_reading_attempts
        WHERE ReadingID = ?
        `,
        [readingId]
    );

    const nextAttemptNo = Number(
        rows[0]?.NextAttemptNo || 1
    );

    return Number.isInteger(nextAttemptNo) && nextAttemptNo > 0
        ? nextAttemptNo
        : 1;
}

// ============================================================
// สร้างชื่อไฟล์รูปมิเตอร์
// ============================================================

function buildMeterImagePaths(readingId, attemptNo) {
    const imageFileName =
        `${readingId}_attempt_${attemptNo}_${Date.now()}.jpg`;

    const savedImagePath = path.join(
        METER_IMAGE_DIR,
        imageFileName
    );

    const relativeImagePath = path
        .relative(process.cwd(), savedImagePath)
        .replaceAll("\\", "/");

    return {
        savedImagePath,
        relativeImagePath
    };
}

// ============================================================
// AI CONTROLLER
// ============================================================

export async function detectMeterReading(req, res, next) {
    console.log("========================================");
    console.log("AI CONTROLLER CALLED");
    console.log("========================================");

    let tempDir = null;

    try {
        // ----------------------------------------------------
        // 1. ตรวจสอบรูปภาพ
        // ----------------------------------------------------

        console.log("File received:", !!req.file);

        if (req.file) {
            console.log("File name:", req.file.originalname);
            console.log("File size:", req.file.size);
            console.log("File type:", req.file.mimetype);
        }

        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "ไม่พบรูปภาพ"
            });
        }

        // ----------------------------------------------------
        // 2. ตรวจสอบ ReadingID
        // ----------------------------------------------------

        const readingId =
            req.body?.ReadingID ?? req.body?.readingId;

        const normalizedReadingId = Number(readingId);

        console.log("ReadingID received:", readingId);

        if (
            readingId === undefined ||
            readingId === null ||
            String(readingId).trim() === "" ||
            !Number.isInteger(normalizedReadingId) ||
            normalizedReadingId <= 0
        ) {
            return res.status(400).json({
                success: false,
                message: "ReadingID ไม่ถูกต้อง"
            });
        }

        // ----------------------------------------------------
        // 3. ค้นหาข้อมูล Reading จาก TiDB
        // ----------------------------------------------------

        console.log("Looking up meter information...");

        const [rows] = await pool.query(
            `
            SELECT
                mr.ReadingID,
                mr.MeterID,
                DATE_FORMAT(mr.ReadingMonth, '%Y-%m') AS ReadingMonth,
                mr.Status AS ReadingStatus,

                m.CustomerID,
                m.Status AS MeterStatus,

                c.CustomerCode,
                c.CustomerName,
                c.HouseNo

            FROM meter_readings mr

            INNER JOIN meters m
                ON mr.MeterID = m.MeterID

            INNER JOIN customers c
                ON m.CustomerID = c.CustomerID

            WHERE mr.ReadingID = ?

            LIMIT 1
            `,
            [normalizedReadingId]
        );

        if (!rows.length) {
            return res.status(404).json({
                success: false,
                message: "ไม่พบข้อมูลมิเตอร์ของ ReadingID นี้"
            });
        }

        const readingInfo = rows[0];

        console.log("Reading information found:", {
            ReadingID: readingInfo.ReadingID,
            MeterID: readingInfo.MeterID,
            CustomerID: readingInfo.CustomerID,
            CustomerCode: readingInfo.CustomerCode,
            CustomerName: readingInfo.CustomerName,
            ReadingMonth: readingInfo.ReadingMonth
        });

        // ----------------------------------------------------
        // 4. ตรวจสอบและจองโควตา OCR ก่อนเริ่มประมวลผล
        // ----------------------------------------------------
        //
        // นับเฉพาะคำขอใหม่หลังเปิดใช้ระบบโควตา
        // ประวัติ meter_reading_attempts เดิมไม่ถูกนำมาหักโควตา
        //
        // เมื่อจองสำเร็จแล้ว แม้ Python OCR ล้มเหลว
        // ก็ถือว่าใช้สิทธิ์ไปแล้ว 1 ครั้ง
        //
        // ----------------------------------------------------

        const quota = await reserveMeterOCRQuota(
            normalizedReadingId
        );

        // หากใช้ครบ 3 ครั้ง ไม่อนุญาตให้เรียก OCR อีก
        if (!quota.allowed) {
            console.warn(
                "OCR quota exhausted:",
                quota
            );

            return res.status(429).json({
                success: false,
                code: "OCR_ATTEMPTS_EXHAUSTED",
                message:
                    "ใช้สิทธิ์ OCR ครบ 3 ครั้งแล้ว กรุณากรอกเลขมิเตอร์ด้วยตนเอง",
                data: {
                    readingId: quota.readingId,
                    attemptCount: quota.attemptCount,
                    maxAttempts: quota.maxAttempts,
                    remainingAttempts: quota.remainingAttempts,
                    canManualEntry: quota.canManualEntry
                }
            });
        }

        console.log("OCR quota reserved:", quota);

        // ----------------------------------------------------
        // 5. สร้าง Temporary Folder สำหรับ OCR
        // ----------------------------------------------------

        console.log("Creating temporary OCR folder...");

        tempDir = await fs.mkdtemp(
            path.join(os.tmpdir(), "smart-village-ocr-")
        );

        const imagePath = path.join(
            tempDir,
            "meter.jpg"
        );

        await fs.writeFile(
            imagePath,
            req.file.buffer
        );

        console.log("OCR image saved:", imagePath);

        // ----------------------------------------------------
        // 6. เรียก Python OCR
        // ----------------------------------------------------

        console.log("Calling Python OCR...");

        const result = await runPythonMeterOCR(imagePath);

        console.log("Python OCR returned:", result);

        // ----------------------------------------------------
        // 7. เตรียมค่าที่จะบันทึกลงฐานข้อมูล
        // ----------------------------------------------------

        const ocrValue =
            result?.meterReading === null ||
            result?.meterReading === undefined
                ? null
                : Number(result.meterReading);

        let ocrConfidence =
            result?.confidence === null ||
            result?.confidence === undefined
                ? null
                : Number(result.confidence);

        // Python ส่ง confidence เป็น 0-1
        // ฐานข้อมูลเก็บเป็นเปอร์เซ็นต์ 0-100
        if (
            ocrConfidence !== null &&
            Number.isFinite(ocrConfidence) &&
            ocrConfidence <= 1
        ) {
            ocrConfidence = Number(
                (ocrConfidence * 100).toFixed(2)
            );
        }

        let aiStatus = result?.aiStatus;

        // แปลงสถานะให้ตรง ENUM ของฐานข้อมูล
        if (
            aiStatus !== "Success" &&
            aiStatus !== "Failed" &&
            aiStatus !== "Review"
        ) {
            if (
                ocrValue === null ||
                !Number.isFinite(ocrValue)
            ) {
                aiStatus = "Failed";
            } else if (
                result?.requiresRetake ||
                result?.status === "UNCERTAIN" ||
                result?.status === "LOW_CONFIDENCE"
            ) {
                aiStatus = "Review";
            } else {
                aiStatus = "Success";
            }
        }

        // ----------------------------------------------------
        // 8. เตรียมโฟลเดอร์เก็บรูปจริง
        // ----------------------------------------------------

        await fs.mkdir(
            METER_IMAGE_DIR,
            { recursive: true }
        );

        // ----------------------------------------------------
        // 9. บันทึก Attempt ลง TiDB
        // รองรับ Retry เมื่อ AttemptNo ซ้ำ
        // ----------------------------------------------------

        const MAX_ATTEMPT_INSERT_RETRIES = 10;

        let attemptNo = null;
        let savedImagePath = null;
        let relativeImagePath = null;
        let attemptResult = null;
        let googleDriveFileId = null;

        for (
            let retry = 0;
            retry < MAX_ATTEMPT_INSERT_RETRIES;
            retry++
        ) {
            attemptNo = await getNextAttemptNo(
                normalizedReadingId
            );

            const imagePaths = buildMeterImagePaths(
                normalizedReadingId,
                attemptNo
            );

            savedImagePath = imagePaths.savedImagePath;
            relativeImagePath = imagePaths.relativeImagePath;

            console.log(
                `AttemptNo candidate: ${attemptNo} ` +
                `(try ${retry + 1}/${MAX_ATTEMPT_INSERT_RETRIES})`
            );

            // บันทึกรูปจริงก่อนสร้าง record
            await fs.writeFile(
                savedImagePath,
                req.file.buffer
            );

            console.log("Meter image saved:", savedImagePath);

            console.log("Attempt data:", {
                ReadingID: normalizedReadingId,
                AttemptNo: attemptNo,
                ImagePath: relativeImagePath,
                OCRValue: ocrValue,
                OCRConfidence: ocrConfidence,
                AIStatus: aiStatus,
                IsSelected: 0
            });

            try {
                const [insertResult] = await pool.query(
                    `
                    INSERT INTO meter_reading_attempts
                    (
                        ReadingID,
                        AttemptNo,
                        ImagePath,
                        OCRValue,
                        OCRConfidence,
                        AIStatus,
                        IsSelected
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    `,
                    [
                        normalizedReadingId,
                        attemptNo,
                        relativeImagePath,
                        ocrValue,
                        ocrConfidence,
                        aiStatus,
                        0
                    ]
                );

                attemptResult = insertResult;

                console.log("Attempt saved:", {
                    AttemptID: attemptResult.insertId,
                    ReadingID: normalizedReadingId,
                    AttemptNo: attemptNo
                });

                // --------------------------------------------
                // อัปโหลดรูปต้นฉบับไป Google Drive
                // --------------------------------------------

                try {
                    console.log(
                        "ReadingMonth before Google Drive upload:",
                        {
                            value: readingInfo.ReadingMonth,
                            type: typeof readingInfo.ReadingMonth,
                            isDate:
                                readingInfo.ReadingMonth instanceof Date
                        }
                    );

                    const driveResult =
                        await uploadMeterImageToGoogleDrive({
                            imageBuffer: req.file.buffer,
                            fileName: path.basename(savedImagePath),
                            mimeType: req.file.mimetype,
                            readingId: normalizedReadingId,
                            attemptNo,
                            readingMonth: String(
                                readingInfo.ReadingMonth || ""
                            ),
                            customerName: String(
                                readingInfo.CustomerName ||
                                "ไม่ทราบชื่อลูกบ้าน"
                            ),
                            customerCode: String(
                                readingInfo.CustomerCode || ""
                            ),
                            houseNo: String(
                                readingInfo.HouseNo || ""
                            )
                        });

                    googleDriveFileId = driveResult.fileId;

                    // บันทึก Google Drive File ID ลง TiDB
                    await pool.query(
                        `
                        UPDATE meter_reading_attempts
                        SET GoogleDriveFileID = ?
                        WHERE AttemptID = ?
                        `,
                        [
                            googleDriveFileId,
                            attemptResult.insertId
                        ]
                    );

                    console.log(
                        "Google Drive upload successful:",
                        {
                            AttemptID: attemptResult.insertId,
                            GoogleDriveFileID: googleDriveFileId
                        }
                    );

                } catch (driveError) {
                    // หากอัปโหลดไม่สำเร็จ
                    // ให้ OCR และการบันทึกผลเดิมทำงานต่อ
                    console.error(
                        "Google Drive upload failed:",
                        driveError.message
                    );
                }

                break;

            } catch (insertError) {
                if (isDuplicateAttemptError(insertError)) {
                    console.warn(
                        `Duplicate AttemptNo ${attemptNo}. Retrying...`
                    );

                    try {
                        await fs.rm(savedImagePath, {
                            force: true
                        });
                    } catch (fileError) {
                        console.warn(
                            "Failed to remove duplicate-attempt image:",
                            fileError
                        );
                    }

                    if (
                        retry === MAX_ATTEMPT_INSERT_RETRIES - 1
                    ) {
                        throw new Error(
                            "ไม่สามารถสร้าง AttemptNo ใหม่ได้ภายใน " +
                            `${MAX_ATTEMPT_INSERT_RETRIES} ครั้ง`
                        );
                    }

                    continue;
                }

                throw insertError;
            }
        }

        if (!attemptResult) {
            throw new Error(
                "ไม่สามารถบันทึก meter_reading_attempts ได้"
            );
        }

        // ----------------------------------------------------
        // 10. ส่งผลกลับ Frontend
        // ----------------------------------------------------

        console.log("========================================");
        console.log("AI PROCESS COMPLETED");
        console.log("========================================");

        return res.json({
            success: true,
            data: {
                ...result,

                readingId: normalizedReadingId,
                customerId: readingInfo.CustomerID,
                customerCode: readingInfo.CustomerCode,
                customerName: readingInfo.CustomerName,
                meterId: readingInfo.MeterID,
                readingMonth: readingInfo.ReadingMonth,

                attemptId: attemptResult.insertId,
                attemptNo,
                imagePath: relativeImagePath,
                googleDriveFileId,

                // สถานะโควตาหลังจองสิทธิ์ OCR ครั้งนี้
                quota: {
                    readingId: quota.readingId,
                    attemptCount: quota.attemptCount,
                    maxAttempts: quota.maxAttempts,
                    remainingAttempts: quota.remainingAttempts,
                    canManualEntry: quota.canManualEntry
                }
            }
        });

    } catch (err) {
        console.error("AI CONTROLLER ERROR:", err);
        return next(err);

    } finally {
        // ----------------------------------------------------
        // 11. ลบ Temporary Folder หลังประมวลผล OCR เสร็จ
        // ----------------------------------------------------

        if (tempDir) {
            try {
                await fs.rm(tempDir, {
                    recursive: true,
                    force: true
                });

                console.log("Temporary OCR folder removed");

            } catch (cleanupError) {
                console.error(
                    "Failed to cleanup OCR folder:",
                    cleanupError
                );
            }
        }
    }
}
