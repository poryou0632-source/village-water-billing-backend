// src/controllers/meterController.js

import { generateBills } from "../services/billingService.js";

import { pool } from "../config/db.js";

// =====================================================

// Configuration

// =====================================================

const FIRST_LIVE_MONTH = "2026-10";

// =====================================================

// Helper

// =====================================================

function isValidMonth(month) {

    return (

        typeof month === "string" &&

        /^\d{4}-\d{2}$/.test(month)

    );

}


async function syncBillsAfterVerification(readingMonth) {
    let month;

    if (readingMonth instanceof Date) {
        month = [
            readingMonth.getFullYear(),
            String(readingMonth.getMonth() + 1).padStart(2, "0")
        ].join("-");
    } else {
        month = String(readingMonth ?? "").slice(0, 7);
    }

    if (!isValidMonth(month)) {
        throw new Error("เดือนไม่ถูกต้องสำหรับการซิงก์บิล");
    }

    // ตุลาคม 2569 เป็นเดือนตั้งต้น ไม่คิดค่าน้ำ
    if (month === FIRST_LIVE_MONTH) {
        return {
            success: true,
            skipped: true,
            message: "เดือนตั้งต้น ไม่ต้องสร้างบิล"
        };
    }

    return generateBills(month);
}


// =====================================================

// GET /api/meter-readings

// =====================================================

export async function getAllMeterReadings(

    req,

    res,

    next

) {

    try {

        const [rows] = await pool.query(

            `

            SELECT

                mr.ReadingID,

                mr.MeterID,

                m.CustomerID,

                c.CustomerCode,

                c.CustomerName,

                c.HouseNo,

                mr.ReadingMonth,

                mr.PreviousReading,

                mr.CurrentReading,

                mr.UsageUnit,

                mr.ReadingDate,

                mr.ReaderID,

                mr.Status,

                mr.VerifiedAt,

                mr.CreatedAt

            FROM meter_readings mr

            INNER JOIN meters m

                ON mr.MeterID = m.MeterID

            INNER JOIN customers c

                ON m.CustomerID = c.CustomerID

            ORDER BY

                mr.ReadingMonth DESC,

                c.CustomerCode ASC

            `

        );

        return res.json({

            success: true,

            data: rows

        });

    }

    catch (err) {

        next(err);

    }

}

// =====================================================

// GET /api/meter-readings/:id

// =====================================================

export async function getMeterReadingById(

    req,

    res,

    next

) {

    try {

        const {

            id

        } = req.params;

        const [rows] =

            await pool.query(

                `

                SELECT

                    mr.ReadingID,

                    mr.MeterID,

                    m.CustomerID,

                    c.CustomerCode,

                    c.CustomerName,

                    c.HouseNo,

                    mr.ReadingMonth,

                    mr.PreviousReading,

                    mr.CurrentReading,

                    mr.UsageUnit,

                    mr.ReadingDate,

                    mr.ReaderID,

                    mr.Status,

                    mr.VerifiedAt,

                    mr.CreatedAt

                FROM meter_readings mr

                INNER JOIN meters m

                    ON mr.MeterID = m.MeterID

                INNER JOIN customers c

                    ON m.CustomerID = c.CustomerID

                WHERE mr.ReadingID = ?

                LIMIT 1

                `,

                [id]

            );

        if (rows.length === 0) {

            return res.status(404).json({

                success: false,

                message:

                    `Meter Reading with ID ${id} not found.`

            });

        }

        return res.json({

            success: true,

            data: rows[0]

        });

    }

    catch (err) {

        next(err);

    }

}

// =====================================================

// POST /api/meter-readings

//

// ใช้สำหรับสร้าง Reading ใหม่

//

// ตุลาคม 2569:

// PreviousReading = NULL

// CurrentReading = ค่าที่ผู้จดยืนยัน

// UsageUnit = NULL

// Status = Verified

//

// พฤศจิกายนเป็นต้นไป:

// PreviousReading ต้องมีค่า

// CurrentReading ต้องมีค่า

// UsageUnit = Current - Previous

// =====================================================

export async function createMeterReading(

    req,

    res,

    next

) {

    try {

        const {

            MeterID,

            ReadingMonth,

            PreviousReading,

            CurrentReading,

            ReadingDate,

            ReaderID,

            Status

        } = req.body;

        // =================================================

        // Validate MeterID

        // =================================================

        if (

            MeterID === undefined ||

            MeterID === null ||

            String(MeterID).trim() === ""

        ) {

            return res.status(400).json({

                success: false,

                message:

                    "MeterID is required."

            });

        }

        // =================================================

        // Validate Month

        // =================================================

        if (

            !isValidMonth(ReadingMonth)

        ) {

            return res.status(400).json({

                success: false,

                message:

                    "ReadingMonth must use YYYY-MM format."

            });

        }

        // =================================================

        // Validate Current Reading

        // =================================================

        if (

            CurrentReading === undefined ||

            CurrentReading === null ||

            String(CurrentReading).trim() === ""

        ) {

            return res.status(400).json({

                success: false,

                message:

                    "CurrentReading is required."

            });

        }

        const current =

            Number(CurrentReading);

        if (

            !Number.isInteger(current) ||

            current < 0

        ) {

            return res.status(400).json({

                success: false,

                message:

                    "CurrentReading must be a non-negative integer."

            });

        }

        // =================================================

        // ตรวจสอบ Meter

        // =================================================

        const [meterRows] =

            await pool.query(

                `

                SELECT

                    m.MeterID,

                    m.CustomerID,

                    m.Status AS MeterStatus,

                    c.CustomerCode,

                    c.CustomerName,

                    c.Status AS CustomerStatus

                FROM meters m

                INNER JOIN customers c

                    ON m.CustomerID = c.CustomerID

                WHERE m.MeterID = ?

                LIMIT 1

                `,

                [MeterID]

            );

        if (meterRows.length === 0) {

            return res.status(404).json({

                success: false,

                message:

                    `MeterID ${MeterID} not found.`

            });

        }

        const meter =

            meterRows[0];

        if (

            meter.MeterStatus !== "Active"

        ) {

            return res.status(400).json({

                success: false,

                message:

                    "ไม่สามารถบันทึกมิเตอร์ของ Meter ที่ไม่ Active ได้"

            });

        }

        if (

            meter.CustomerStatus !== "Active"

        ) {

            return res.status(400).json({

                success: false,

                message:

                    "ไม่สามารถบันทึกมิเตอร์ของลูกบ้านที่ไม่ Active ได้"

            });

        }

        // =================================================

        // ตรวจ Duplicate Reading

        //

        // Historical สามารถซ้ำได้

        // แต่ Live Reading ของ Meter เดียวกัน

        // ในเดือนเดียวกันไม่ควรสร้างซ้ำ

        // =================================================

        const [duplicateRows] =

            await pool.query(

                `

                SELECT

                    ReadingID,

                    Status

                FROM meter_readings

                WHERE MeterID = ?

                AND ReadingMonth = ?

                AND Status <> 'Historical'

                LIMIT 1

                `,

                [

                    MeterID,

                    `${ReadingMonth}-01`

                ]

            );

        if (

            duplicateRows.length > 0

        ) {

            return res.status(409).json({

                success: false,

                message:

                    "มิเตอร์นี้มีข้อมูลของเดือนดังกล่าวอยู่แล้ว",

                ReadingID:

                    duplicateRows[0].ReadingID

            });

        }

        // =================================================

        // October Baseline

        // =================================================

        const isFirstLiveMonth =
            String(ReadingMonth ?? "").slice(0, 7) === 
            FIRST_LIVE_MONTH;

        let previous = null;

        let usage = null;

        if (isFirstLiveMonth) {

            // ---------------------------------------------

            // ตุลาคม = Baseline

            // ---------------------------------------------

            previous = null;

            usage = null;

        }

        else {

            // ---------------------------------------------

            // เดือนถัดจาก October

            // ต้องหา Previous จากเดือนก่อนหน้า

            //

            // ใช้เฉพาะ Verified

            // ไม่ใช้ Historical

            // ---------------------------------------------

            const [previousRows] =

                await pool.query(

                    `

                    SELECT

                        CurrentReading

                    FROM meter_readings

                    WHERE MeterID = ?

                    AND ReadingMonth = DATE_SUB(

                        ?,

                        INTERVAL 1 MONTH

                    )

                    AND Status = 'Verified'

                    ORDER BY ReadingID DESC

                    LIMIT 1

                    `,

                    [

                        MeterID,

                        `${ReadingMonth}-01`

                    ]

                );

            if (

                previousRows.length === 0 ||

                previousRows[0].CurrentReading === null

            ) {

                return res.status(400).json({

                    success: false,

                    message:

                        "ไม่พบเลขมิเตอร์เดือนก่อนหน้าที่ได้รับการยืนยันแล้ว"

                });

            }

            previous =

                Number(

                    previousRows[0]

                        .CurrentReading

                );

            usage =

                current - previous;

            if (usage < 0) {

                return res.status(400).json({

                    success: false,

                    message:

                        "เลขมิเตอร์ปัจจุบันต้องไม่น้อยกว่าเลขมิเตอร์เดือนก่อนหน้า"

                });

            }

        }

        // =================================================

        // Status

        // =================================================

        let finalStatus =

            Status || "Pending";

        const allowedStatuses = [

            "Pending",

            "Verified",

            "Rejected"

        ];

        if (

            !allowedStatuses.includes(

                finalStatus

            )

        ) {

            finalStatus =

                "Pending";

        }

        // =================================================

        // Reading Date

        // =================================================

        const finalReadingDate =

            ReadingDate ||

            new Date();

        // =================================================

        // Insert

        // =================================================

        const [result] =

            await pool.query(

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

                    VerifiedAt

                )

                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)

                `,

                [

                    MeterID,

                    `${ReadingMonth}-01`,

                    previous,

                    current,

                    usage,

                    finalReadingDate,

                    ReaderID ?? null,

                    finalStatus,

                    finalStatus === "Verified"

                        ? new Date()

                        : null

                ]

            );

        // =================================================

        // Get Created Reading

        // =================================================

        const [rows] =

            await pool.query(

                `

                SELECT

                    mr.ReadingID,

                    mr.MeterID,

                    m.CustomerID,

                    c.CustomerCode,

                    c.CustomerName,

                    c.HouseNo,

                    mr.ReadingMonth,

                    mr.PreviousReading,

                    mr.CurrentReading,

                    mr.UsageUnit,

                    mr.ReadingDate,

                    mr.ReaderID,

                    mr.Status,

                    mr.VerifiedAt,

                    mr.CreatedAt

                FROM meter_readings mr

                INNER JOIN meters m

                    ON mr.MeterID = m.MeterID

                INNER JOIN customers c

                    ON m.CustomerID = c.CustomerID

                WHERE mr.ReadingID = ?

                LIMIT 1

                `,

                [result.insertId]

            );
        
            
let billingSync = null;

if (finalStatus === "Verified") {
    try {
        billingSync = await syncBillsAfterVerification(
            ReadingMonth
        );
    } catch (billingError) {
        console.error(
            "Billing sync failed after creating meter reading:",
            billingError
        );

        billingSync = {
            success: false,
            message: billingError.message
        };
    }
}

        return res.status(201).json({

            success: true,

            message:

                isFirstLiveMonth

                    ? "บันทึกค่าเริ่มต้นมิเตอร์เดือนตุลาคมเรียบร้อย"

                    : "บันทึกเลขมิเตอร์เรียบร้อย",

            data:

                rows[0],
                billingSync
        });

    }

    catch (err) {

        next(err);

    }

}

// =====================================================

// PUT /api/meter-readings/:id

//

// ใช้แก้ CurrentReading

// =====================================================

export async function updateMeterReading(

    req,

    res,

    next

) {

    try {

        const {

            id

        } = req.params;

        const {

            CurrentReading,

            ReadingDate,

            ReaderID,

            Status,

            AttemptID

        } = req.body;

        // =================================================

        // Validate Current Reading

        // =================================================

        if (

            CurrentReading === undefined ||

            CurrentReading === null ||

            String(CurrentReading).trim() === ""

        ) {

            return res.status(400).json({

                success: false,

                message:

                    "CurrentReading is required."

            });

        }

        const current =

            Number(CurrentReading);

        if (

            !Number.isInteger(current) ||

            current < 0

        ) {

            return res.status(400).json({

                success: false,

                message:

                    "CurrentReading must be a non-negative integer."

            });

        }

        // =================================================

        // Load Existing Reading

        // =================================================

        const [rows] =

            await pool.query(

                "SELECT * FROM meter_readings WHERE ReadingID = ? LIMIT 1",

                [id]

            );

        if (rows.length === 0) {

            return res.status(404).json({

                success: false,

                message:

                    `Meter Reading with ID ${id} not found.`

            });

        }

        const meterReading =

            rows[0];

        const previous =

            meterReading.PreviousReading === null

                ? null

                : Number(

                    meterReading.PreviousReading

                );

        // =================================================

        // October Baseline

        // =================================================

        const isFirstLiveMonth =

            (() => {

                // TiDB / mysql2 อาจคืน DATE เป็น JavaScript Date object

                // จึง normalize ให้เป็น YYYY-MM ก่อนตรวจว่าเป็นเดือนแรก

                // เพื่อรองรับทั้ง Date object และ string

                if (meterReading.ReadingMonth instanceof Date) {

                    const year =

                        meterReading.ReadingMonth.getFullYear();

                    const month =

                        String(

                            meterReading.ReadingMonth.getMonth() + 1

                        ).padStart(2, "0");

                    return `${year}-${month}` ===

                        FIRST_LIVE_MONTH;

                }

                const rawReadingMonth =

                    String(

                        meterReading.ReadingMonth ?? ""

                    );

                return rawReadingMonth.slice(0, 7) ===

                    FIRST_LIVE_MONTH;

            })();

        let usage = null;

        if (isFirstLiveMonth) {

            // October ไม่มี Previous

            usage = null;

        }

        else {

            if (

                previous === null

            ) {

                return res.status(400).json({

                    success: false,

                    message:

                        "ไม่พบเลขมิเตอร์เดือนก่อนหน้า"

                });

            }

            if (

                current < previous

            ) {

                return res.status(400).json({

                    success: false,

                    message:

                        "เลขมิเตอร์ปัจจุบันต้องไม่น้อยกว่าเลขมิเตอร์เดือนก่อนหน้า"

                });

            }

            usage =

                current - previous;

        }

        // =================================================

        // Determine Status

        // =================================================

        let finalStatus =

            Status || "Verified";

        const allowedStatuses = [

            "Pending",

            "Verified",

            "Rejected"

        ];

        if (

            !allowedStatuses.includes(

                finalStatus

            )

        ) {

            finalStatus =

                "Verified";

        }

        const verifiedAt =

            finalStatus === "Verified"

                ? new Date()

                : null;

// =================================================

// Update

// =================================================

await pool.query(

    `

    UPDATE meter_readings

    SET

        CurrentReading = ?,

        UsageUnit = ?,

        ReadingDate = COALESCE(?, ReadingDate),

        ReaderID = COALESCE(?, ReaderID),

        Status = ?,

        VerifiedAt = ?

    WHERE ReadingID = ?

    `,

    [

        current,

        usage,

        ReadingDate ?? null,

        ReaderID ?? null,

        finalStatus,

        verifiedAt,

        id

    ]

);

        // =================================================

        // Select AI Attempt

        //

        // AttemptID คือรูปที่ผู้ใช้ตรวจสอบและกดยืนยัน

        // ต้องเป็น Attempt ของ ReadingID เดียวกันเท่านั้น

        // =================================================

        if (

            AttemptID !== undefined &&

            AttemptID !== null &&

            String(AttemptID).trim() !== ""

        ) {

            const attemptId =

                Number(AttemptID);

            if (

                !Number.isInteger(attemptId) ||

                attemptId <= 0

            ) {

                return res.status(400).json({

                    success: false,

                    message:

                        "AttemptID ไม่ถูกต้อง"

                });

            }

            const [attemptRows] =

                await pool.query(

                    `

                    SELECT

                        AttemptID,

                        ReadingID

                    FROM meter_reading_attempts

                    WHERE AttemptID = ?

                    AND ReadingID = ?

                    LIMIT 1

                    `,

                    [

                        attemptId,

                        id

                    ]

                );

            if (

                attemptRows.length === 0

            ) {

                return res.status(400).json({

                    success: false,

                    message:

                        "AttemptID ไม่ตรงกับ ReadingID นี้"

                });

            }

            await pool.query(

                `

                UPDATE meter_reading_attempts

                SET

                    IsSelected = 0

                WHERE ReadingID = ?

                `,

                [

                    id

                ]

            );

            await pool.query(

                `

                UPDATE meter_reading_attempts

                SET

                    IsSelected = 1

                WHERE AttemptID = ?

                AND ReadingID = ?

                `,

                [

                    attemptId,

                    id

                ]

            );

        }

// =================================================

        // Return Updated Row

        // =================================================

        const [updatedRows] =

            await pool.query(

                `

                SELECT

                    mr.ReadingID,

                    mr.MeterID,

                    m.CustomerID,

                    c.CustomerCode,

                    c.CustomerName,

                    c.HouseNo,

                    mr.ReadingMonth,

                    mr.PreviousReading,

                    mr.CurrentReading,

                    mr.UsageUnit,

                    mr.ReadingDate,

                    mr.ReaderID,

                    mr.Status,

                    mr.VerifiedAt,

                    mr.CreatedAt

                FROM meter_readings mr

                INNER JOIN meters m

                    ON mr.MeterID = m.MeterID

                INNER JOIN customers c

                    ON m.CustomerID = c.CustomerID

                WHERE mr.ReadingID = ?

                LIMIT 1

                `,

                [id]

            );
        
let billingSync = null;

if (finalStatus === "Verified") {
    try {
        billingSync = await syncBillsAfterVerification(
            meterReading.ReadingMonth
        );
    } catch (billingError) {
        console.error(
            "Billing sync failed after updating meter reading:",
            billingError
        );

        billingSync = {
            success: false,
            message: billingError.message
        };
    }
}

        return res.json({

            success: true,

            message:

                "บันทึกเลขมิเตอร์เรียบร้อย",

            data:

                updatedRows[0],
                billingSync

        });

    }

    catch (err) {

        next(err);

    }

}

// =====================================================

// DELETE /api/meter-readings/:id

// =====================================================

export async function deleteMeterReading(

    req,

    res,

    next

) {

    try {

        const {

            id

        } = req.params;

        const [result] =

            await pool.query(

                `

                DELETE FROM meter_readings

                WHERE ReadingID = ?

                `,

                [id]

            );

        if (

            result.affectedRows === 0

        ) {

            return res.status(404).json({

                success: false,

                message:

                    `Meter Reading with ID ${id} not found.`

            });

        }

        return res.json({

            success: true,

            message:

                "Meter Reading deleted successfully."

        });

    }

    catch (err) {

        next(err);

    }

}

// =====================================================

// POST /api/meter-readings/draft

//

// ใช้สร้าง ReadingID ก่อนเริ่ม OCR

//

// กรณี:

// - ยังไม่มี ReadingID

// - Meter Reader กดถ่ายรูป

// - ยังไม่มี CurrentReading

//

// October 2569:

// PreviousReading = NULL

// CurrentReading = NULL

// UsageUnit = NULL

// Status = Pending

// =====================================================

export async function createMeterReadingDraft(

    req,

    res,

    next

) {

    try {

        const {

            MeterID,

            ReadingMonth,

            ReaderID

        } = req.body;

        // =================================================

        // Validate MeterID

        // =================================================

        if (

            MeterID === undefined ||

            MeterID === null ||

            String(MeterID).trim() === ""

        ) {

            return res.status(400).json({

                success: false,

                message:

                    "MeterID is required."

            });

        }

        // =================================================

        // Validate Month

        // =================================================

        if (

            !isValidMonth(ReadingMonth)

        ) {

            return res.status(400).json({

                success: false,

                message:

                    "ReadingMonth must use YYYY-MM format."

            });

        }

        // =================================================

        // ตรวจสอบ Meter

        // =================================================

        const [meterRows] =

            await pool.query(

                `

                SELECT

                    m.MeterID,

                    m.CustomerID,

                    m.Status AS MeterStatus,

                    c.CustomerCode,

                    c.CustomerName,

                    c.Status AS CustomerStatus

                FROM meters m

                INNER JOIN customers c

                    ON m.CustomerID =

                       c.CustomerID

                WHERE m.MeterID = ?

                LIMIT 1

                `,

                [MeterID]

            );

        if (

            meterRows.length === 0

        ) {

            return res.status(404).json({

                success: false,

                message:

                    `MeterID ${MeterID} not found.`

            });

        }

        const meter =

            meterRows[0];

        // =================================================

        // Meter ต้อง Active

        // =================================================

        if (

            meter.MeterStatus !== "Active"

        ) {

            return res.status(400).json({

                success: false,

                message:

                    "ไม่สามารถสร้างรายการของ Meter ที่ไม่ Active ได้"

            });

        }

        // =================================================

        // Customer ต้อง Active

        // =================================================

        if (

            meter.CustomerStatus !== "Active"

        ) {

            return res.status(400).json({

                success: false,

                message:

                    "ไม่สามารถสร้างรายการของลูกบ้านที่ไม่ Active ได้"

            });

        }

        // =================================================

        // ตรวจ Duplicate

        //

        // Historical สามารถซ้ำได้

        // Live Reading ห้ามซ้ำ

        // =================================================

        const [duplicateRows] =

            await pool.query(

                `

                SELECT

                    ReadingID,

                    Status

                FROM meter_readings

                WHERE MeterID = ?

                AND ReadingMonth = ?

                AND Status <> 'Historical'

                LIMIT 1

                `,

                [

                    MeterID,

                    `${ReadingMonth}-01`

                ]

            );

        // =================================================

        // ถ้ามี Reading อยู่แล้ว

        // ให้คืน Reading เดิม

        //

        // ป้องกันการกดถ่ายซ้ำแล้วสร้างหลาย Reading

        // =================================================

        if (

            duplicateRows.length > 0

        ) {

            const existingReadingId =

                duplicateRows[0].ReadingID;

            const [existingRows] =

                await pool.query(

                    `

                    SELECT

                        mr.ReadingID,

                        mr.MeterID,

                        m.CustomerID,

                        c.CustomerCode,

                        c.CustomerName,

                        c.HouseNo,

                        mr.ReadingMonth,

                        mr.PreviousReading,

                        mr.CurrentReading,

                        mr.UsageUnit,

                        mr.ReadingDate,

                        mr.ReaderID,

                        mr.Status,

                        mr.VerifiedAt,

                        mr.CreatedAt

                    FROM meter_readings mr

                    INNER JOIN meters m

                        ON mr.MeterID =

                           m.MeterID

                    INNER JOIN customers c

                        ON m.CustomerID =

                           c.CustomerID

                    WHERE mr.ReadingID = ?

                    LIMIT 1

                    `,

                    [

                        existingReadingId

                    ]

                );

            return res.json({

                success: true,

                existing: true,

                message:

                    "พบรายการจดมิเตอร์ของเดือนนี้อยู่แล้ว",

                data:

                    existingRows[0]

            });

        }

        // =================================================

        // October Baseline

        //

        // ตอนสร้าง Draft:

        //

        // PreviousReading = NULL

        // CurrentReading = NULL

        // UsageUnit = NULL

        //

        // ยังไม่ Verified

        // =================================================

        const isFirstLiveMonth =
    	    String(ReadingMonth ?? "").slice(0, 7) === 
            FIRST_LIVE_MONTH;

        let previous = null;

        // =================================================

        // เดือนถัดจาก October

        //

        // ถ้าสร้าง Draft ของเดือน November

        // ต้องดึง PreviousReading จาก October

        //

        // ใช้เฉพาะ Verified

        // =================================================

        if (!isFirstLiveMonth) {

            const [previousRows] =

                await pool.query(

                    `

                    SELECT

                        CurrentReading

                    FROM meter_readings

                    WHERE MeterID = ?

                    AND ReadingMonth = DATE_SUB(

                        ?,

                        INTERVAL 1 MONTH

                    )

                    AND Status = 'Verified'

                    ORDER BY ReadingID DESC

                    LIMIT 1

                    `,

                    [

                        MeterID,

                        `${ReadingMonth}-01`

                    ]

                );

            if (

                previousRows.length === 0 ||

                previousRows[0].CurrentReading === null

            ) {

                return res.status(400).json({

                    success: false,

                    message:

                        "ไม่พบเลขมิเตอร์เดือนก่อนหน้าที่ได้รับการยืนยันแล้ว"

                });

            }

            previous =

                Number(

                    previousRows[0]

                        .CurrentReading

                );

        }

        // =================================================

        // Insert Draft

        // =================================================

        const [result] =

            await pool.query(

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

                    VerifiedAt

                )

                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)

                `,

                [

                    MeterID,

                    `${ReadingMonth}-01`,

                    previous,

                    null,

                    null,

                    new Date(),

                    ReaderID ?? null,

                    "Pending",

                    null

                ]

            );

        // =================================================

        // Get Created Draft

        // =================================================

        const [rows] =

            await pool.query(

                `

                SELECT

                    mr.ReadingID,

                    mr.MeterID,

                    m.CustomerID,

                    c.CustomerCode,

                    c.CustomerName,

                    c.HouseNo,

                    mr.ReadingMonth,

                    mr.PreviousReading,

                    mr.CurrentReading,

                    mr.UsageUnit,

                    mr.ReadingDate,

                    mr.ReaderID,

                    mr.Status,

                    mr.VerifiedAt,

                    mr.CreatedAt

                FROM meter_readings mr

                INNER JOIN meters m

                    ON mr.MeterID =

                       m.MeterID

                INNER JOIN customers c

                    ON m.CustomerID =

                       c.CustomerID

                WHERE mr.ReadingID = ?

                LIMIT 1

                `,

                [

                    result.insertId

                ]

            );

        // =================================================

        // Response

        // =================================================

        return res.status(201).json({

            success: true,

            existing: false,

            message:

                isFirstLiveMonth

                    ? "สร้างรายการจดมิเตอร์เดือนตุลาคมแล้ว"

                    : "สร้างรายการจดมิเตอร์แล้ว",

            data:

                rows[0]

        });

    }

    catch (err) {

        next(err);

    }

}
