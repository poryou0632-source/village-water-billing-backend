// src/services/meterWorkspaceService.js

import { pool } from "../config/db.js";


const FIRST_LIVE_MONTH =
    "2026-10";


// =========================================================
// Get Meter Workspace
// =========================================================

export async function getWorkspaceData(
    month = FIRST_LIVE_MONTH
) {

    // -----------------------------------------------------
    // คำนวณเดือนก่อนหน้า
    // -----------------------------------------------------

    const [year, monthNumber] =
        month
            .split("-")
            .map(Number);


    const previousDate =
        new Date(
            year,
            monthNumber - 2,
            1
        );


    const previousMonth =
        `${previousDate.getFullYear()}-${String(
            previousDate.getMonth() + 1
        ).padStart(2, "0")}`;


    // -----------------------------------------------------
    // ดึงข้อมูล Customer + Meter + Reading
    // -----------------------------------------------------

    const [rows] =
        await pool.query(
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

                prev.CurrentReading
                    AS PreviousMonthReading

            FROM customers c

            INNER JOIN meters m

                ON m.CustomerID =
                    c.CustomerID

                AND m.Status =
                    'Active'


            LEFT JOIN meter_readings mr

                ON mr.MeterID =
                    m.MeterID

                AND DATE_FORMAT(
                    mr.ReadingMonth,
                    '%Y-%m'
                ) = ?


            LEFT JOIN meter_readings prev

                ON prev.MeterID =
                    m.MeterID

                AND DATE_FORMAT(
                    prev.ReadingMonth,
                    '%Y-%m'
                ) = ?

                AND prev.Status =
                    'Verified'


            WHERE c.Status =
                'Active'


            ORDER BY
                c.CustomerCode ASC
            `,

            [
                month,
                previousMonth
            ]
        );


    // -----------------------------------------------------
    // Available Months
    // -----------------------------------------------------

    const [monthRows] =
        await pool.query(
            `
            SELECT DISTINCT
                Month

            FROM (

                SELECT
                    DATE_FORMAT(
                        ReadingMonth,
                        '%Y-%m'
                    ) AS Month

                FROM meter_readings


                UNION


                SELECT ?

                UNION


                SELECT ?

            ) AS months

            WHERE Month IS NOT NULL

            ORDER BY Month ASC
            `,

            [
                FIRST_LIVE_MONTH,
                month
            ]
        );


    // -----------------------------------------------------
    // Return
    // -----------------------------------------------------

    return {

        months:
            monthRows.map(
                row => row.Month
            ),


        readings:

            rows.map(
                row => {

                    // -------------------------------------
                    // October = Baseline
                    // -------------------------------------

                    if (
                        month ===
                        FIRST_LIVE_MONTH
                    ) {

                        return {

                            ReadingID:
                                row.ReadingID,

                            MeterID:
                                row.MeterID,

                            CustomerID:
                                row.CustomerID,

                            CustomerCode:
                                row.CustomerCode,

                            CustomerName:
                                row.CustomerName,

                            HouseNo:
                                row.HouseNo ??
                                "-",

                            PreviousReading:
                                row.PreviousReading,

                            CurrentReading:
                                row.CurrentReading,

                            UsageUnit:
                                row.UsageUnit,

                            ReadingDate:
                                row.ReadingDate,

                            ReaderID:
                                row.ReaderID,

                            Status:
                                row.ReadingID !== null

                                    ? (
                                        row.ReadingStatus ||
                                        "Pending"
                                    )

                                    : "Pending",

                            VerifiedAt:
                                row.VerifiedAt

                        };

                    }


                    // -------------------------------------
                    // November เป็นต้นไป
                    // -------------------------------------
                    //
                    // ถ้ายังไม่มี Reading ของเดือนนี้
                    // ใช้ CurrentReading จากเดือนก่อน
                    // เป็น PreviousReading
                    //
                    // -------------------------------------

                    const previousReading =
                        row.PreviousReading !== null &&
                        row.PreviousReading !== undefined

                            ? row.PreviousReading

                            : row.PreviousMonthReading;


                    return {

                        ReadingID:
                            row.ReadingID,

                        MeterID:
                            row.MeterID,

                        CustomerID:
                            row.CustomerID,

                        CustomerCode:
                            row.CustomerCode,

                        CustomerName:
                            row.CustomerName,

                        HouseNo:
                            row.HouseNo ??
                            "-",

                        PreviousReading:
                            previousReading,

                        CurrentReading:
                            row.CurrentReading,

                        UsageUnit:
                            row.UsageUnit,

                        ReadingDate:
                            row.ReadingDate,

                        ReaderID:
                            row.ReaderID,

                        Status:
                            row.ReadingID !== null

                                ? (
                                    row.ReadingStatus ||
                                    "Pending"
                                )

                                : "Pending",

                        VerifiedAt:
                            row.VerifiedAt

                    };

                }
            )

    };

}