
// src/services/meterWorkspaceService.js

import { pool } from "../config/db.js";

const FIRST_LIVE_MONTH = "2026-10";

// =========================================================
// Get Meter Workspace
// =========================================================

export async function getWorkspaceData(month = FIRST_LIVE_MONTH) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
        throw new Error("Invalid month format. Use YYYY-MM.");
    }

    // คำนวณเดือนก่อนหน้าโดยไม่แปลง DATE จากฐานข้อมูลเป็น JavaScript Date
    const [year, monthNumber] = month.split("-").map(Number);
    const previousDate = new Date(year, monthNumber - 2, 1);
    const previousMonth =
        `${previousDate.getFullYear()}-${String(
            previousDate.getMonth() + 1
        ).padStart(2, "0")}`;

    // ดึงเฉพาะมิเตอร์ที่ Active และรายการอ่านของเดือนที่เลือก
    // เดือนก่อนหน้าต้องยอมรับสถานะ Confirmed ด้วย เพราะรายการตั้งต้น
    // ของมิเตอร์ใหม่ในเดือนตุลาคมถูกสร้างด้วย Status = Confirmed
    const [rows] = await pool.query(
        `
        SELECT
            c.CustomerID,
            c.CustomerCode,
            c.CustomerName,
            c.HouseNo,
            c.Phone,

            m.MeterID,
            m.Status AS MeterStatus,

            mr.ReadingID,
            mr.ReadingMonth,
            mr.PreviousReading,
            mr.CurrentReading,
            mr.UsageUnit,
            mr.ReadingDate,
            mr.ReaderID,
            mr.Status AS ReadingStatus,
            mr.VerifiedAt,

            prev.CurrentReading AS PreviousMonthReading,
            prev.ReadingID AS PreviousMonthReadingID,
            prev.Status AS PreviousMonthReadingStatus

        FROM customers c

        INNER JOIN meters m
            ON m.CustomerID = c.CustomerID
           AND m.Status = 'Active'

        LEFT JOIN meter_readings mr
            ON mr.MeterID = m.MeterID
           AND mr.ReadingMonth >= STR_TO_DATE(
                CONCAT(?, '-01'), '%Y-%m-%d'
           )
           AND mr.ReadingMonth < DATE_ADD(
                STR_TO_DATE(CONCAT(?, '-01'), '%Y-%m-%d'),
                INTERVAL 1 MONTH
           )

        LEFT JOIN meter_readings prev
            ON prev.MeterID = m.MeterID
           AND prev.ReadingMonth >= STR_TO_DATE(
                CONCAT(?, '-01'), '%Y-%m-%d'
           )
           AND prev.ReadingMonth < DATE_ADD(
                STR_TO_DATE(CONCAT(?, '-01'), '%Y-%m-%d'),
                INTERVAL 1 MONTH
           )
           AND prev.Status IN ('Confirmed', 'Historical')

        WHERE c.Status = 'Active'

        ORDER BY c.CustomerCode ASC
        `,
        [month, month, previousMonth, previousMonth]
    );

    const [monthRows] = await pool.query(
        `
        SELECT DISTINCT Month
        FROM (
            SELECT
                DATE_FORMAT(ReadingMonth, '%Y-%m') AS Month
            FROM meter_readings

            UNION
            SELECT ?

            UNION
            SELECT ?
        ) AS months
        WHERE Month IS NOT NULL
        ORDER BY Month ASC
        `,
        [FIRST_LIVE_MONTH, month]
    );

    const readings = rows.map((row) => {
        // ตุลาคมเป็นเดือนตั้งต้นของระบบ: แสดงค่าจากรายการเดือนตุลาคมตรง ๆ
        if (month === FIRST_LIVE_MONTH) {
            return {
                ReadingID: row.ReadingID,
                ReadingMonth: month,
                MeterID: row.MeterID,
                CustomerID: row.CustomerID,
                CustomerCode: row.CustomerCode,
                CustomerName: row.CustomerName,
                HouseNo: row.HouseNo ?? "-",
                PreviousReading: row.PreviousReading,
                CurrentReading: row.CurrentReading,
                UsageUnit: row.UsageUnit,
                ReadingDate: row.ReadingDate,
                ReaderID: row.ReaderID,
                Status: row.ReadingID !== null
                    ? (row.ReadingStatus || "Pending")
                    : "Pending",
                VerifiedAt: row.VerifiedAt
            };
        }

        // ถ้ามีรายการของเดือนปัจจุบันแล้ว ให้ใช้ PreviousReading
        // ของรายการนั้นก่อน หากยังไม่มีค่า ให้ fallback ไปยังเลขครั้งนี้
        // ของเดือนก่อนหน้า (รวมถึงค่า 0 ซึ่งเป็นค่าที่ถูกต้อง)
        const previousReading =
            row.PreviousReading !== null &&
            row.PreviousReading !== undefined
                ? row.PreviousReading
                : row.PreviousMonthReading;

        return {
            ReadingID: row.ReadingID,
            ReadingMonth: month,
            MeterID: row.MeterID,
            CustomerID: row.CustomerID,
            CustomerCode: row.CustomerCode,
            CustomerName: row.CustomerName,
            HouseNo: row.HouseNo ?? "-",
            PreviousReading: previousReading,
            CurrentReading: row.CurrentReading,
            UsageUnit: row.UsageUnit,
            ReadingDate: row.ReadingDate,
            ReaderID: row.ReaderID,
            Status: row.ReadingID !== null
                ? (row.ReadingStatus || "Pending")
                : "Pending",
            VerifiedAt: row.VerifiedAt
        };
    });

    return {
        months: monthRows.map((row) => row.Month),
        readings
    };
}
