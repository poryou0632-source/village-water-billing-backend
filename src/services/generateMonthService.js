// src/services/generateMonthService.js

import { pool } from "../config/db.js";

export async function generateNextMonth(

    fromMonth,

    toMonth

) {

    const connection =
        await pool.getConnection();

    try {

        await connection.beginTransaction();

        // =====================================
        // ตรวจสอบว่ามีข้อมูลเดือนปลายทางแล้วหรือยัง
        // =====================================

        const [existing] =
            await connection.query(

                `
                SELECT
                    COUNT(*) AS Total
                FROM meter_readings
                WHERE DATE_FORMAT(
                    ReadingMonth,
                    '%Y-%m'
                ) = ?
                `,

                [toMonth]

            );

        if (existing[0].Total > 0) {

            throw new Error(

                `เดือน ${toMonth} มีข้อมูลอยู่แล้ว`

            );

        }

        // =====================================
        // ค้นหาข้อมูลล่าสุดที่ "ยืนยันแล้ว"
        // ของลูกค้าแต่ละราย
        // =====================================

        const [rows] =
            await connection.query(

                `
                SELECT

                    mr.CustomerID,

                    mr.CurrentReading,

                    mr.ReadingMonth AS PreviousReadingMonth

                FROM meter_readings mr

                INNER JOIN (

                    SELECT

                        CustomerID,

                        MAX(ReadingMonth) AS LastReadingMonth

                    FROM meter_readings

                    WHERE

                        Status = 'Confirmed'

                        AND CurrentReading IS NOT NULL

                        AND ReadingMonth < ?

                    GROUP BY CustomerID

                ) latest

                    ON mr.CustomerID = latest.CustomerID

                    AND mr.ReadingMonth = latest.LastReadingMonth

                ORDER BY

                    mr.CustomerID
                `,

                [

                    `${toMonth}-01`

                ]

            );

        // =====================================
        // สร้างข้อมูลเดือนใหม่
        // =====================================

        let created = 0;

        for (const row of rows) {

            const previousMonth =

                row.PreviousReadingMonth
                    ? new Date(row.PreviousReadingMonth)
                    : null;

            const currentMonth =

                new Date(`${fromMonth}-01`);

            const carryForward =

                previousMonth

                    ? previousMonth.getTime() !== currentMonth.getTime()

                    : false;

            await connection.query(

                `
                INSERT INTO meter_readings
                (

                    CustomerID,

                    ReadingMonth,

                    PreviousReading,

                    PreviousReadingMonth,

                    CarryForward,

                    CurrentReading,

                    UsageUnit,

                    ReadingDate,

                    ReaderName,

                    Status

                )

                VALUES

                (

                    ?,

                    ?,

                    ?,

                    ?,

                    ?,

                    NULL,

                    NULL,

                    NULL,

                    NULL,

                    'Pending'

                )
                `,

                [

                    row.CustomerID,

                    `${toMonth}-01`,

                    row.CurrentReading,

                    row.PreviousReadingMonth,

                    carryForward ? 1 : 0

                ]

            );

            created++;

        }

        await connection.commit();

        return {

            success: true,

            fromMonth,

            toMonth,

            created

        };

    }

    catch (err) {

        await connection.rollback();

        throw err;

    }

    finally {

        connection.release();

    }

}