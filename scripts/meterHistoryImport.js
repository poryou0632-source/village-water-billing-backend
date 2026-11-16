// scripts/meterHistoryImport.js

import ExcelJS from "exceljs";
import { pool } from "../src/config/db.js";

// ======================================
// Load Excel
// ======================================

const workbook = new ExcelJS.Workbook();

await workbook.xlsx.readFile("./data/meter_history.xlsx");

const worksheet = workbook.getWorksheet(1);

console.log("==========================================");
console.log("Village Water Billing");
console.log("Meter History Import Engine V3");
console.log("==========================================");

console.log("Sheet :", worksheet.name);
console.log("Rows  :", worksheet.rowCount);

// ======================================
// Header
// ======================================

console.log("\n===== HEADER =====");

const header = worksheet.getRow(1);

header.eachCell((cell, index) => {

    console.log(index, ":", cell.value);

});

// ======================================
// Customer Summary
// ======================================

const [[customerSummary]] =
    await pool.query(

        `
        SELECT COUNT(*) AS total
        FROM customers
        `

    );

console.log("\nCustomers :", customerSummary.total);

// ======================================
// Statistics
// ======================================

let imported = 0;
let duplicate = 0;
let skipped = 0;
let customerNotFound = 0;
let errorCount = 0;

const totalRows =
    worksheet.rowCount - 1;

// ======================================
// Transaction
// ======================================

const connection =
    await pool.getConnection();

try {

    await connection.beginTransaction();

    console.log("\n===== IMPORT START =====");

    for (

        let rowNumber = 2;

        rowNumber <= worksheet.rowCount;

        rowNumber++

    ) {

        try {

            const row =
                worksheet.getRow(rowNumber);

            const customerCode =
                row.getCell(1).text.trim();

            const readingDate =
                row.getCell(2).value;

            const previousReading =
                row.getCell(3).value;

            const currentReading =
                row.getCell(4).value;

            const usageUnit =
                row.getCell(5).value;

            // ======================================
            // Skip Empty Customer
            // ======================================

            if (!customerCode) {

                skipped++;

                continue;

            }

            // ======================================
            // Find CustomerID
            // ======================================

            const [customerRows] =
                await connection.query(

                    `
                    SELECT CustomerID
                    FROM customers
                    WHERE CustomerCode = ?
                    `,

                    [customerCode]

                );

            if (customerRows.length === 0) {

                customerNotFound++;

                console.log(

                    `❌ Customer Not Found : ${customerCode}`

                );

                continue;

            }

            const customerID =
                customerRows[0].CustomerID;

            // ======================================
            // Import
            // ======================================

            const [result] =
                await connection.query(

                    `
                    INSERT IGNORE INTO meter_readings
                    (
                        CustomerID,
                        ReadingMonth,
                        PreviousReading,
                        CurrentReading,
                        UsageUnit,
                        ReadingDate,
                        ReaderName,
                        Status
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    `,

                    [

                        customerID,

                        readingDate,

                        previousReading ?? null,

                        currentReading ?? null,

                        usageUnit ?? null,

                        readingDate,

                        null,

                        "Confirmed"

                    ]

                );

            if (result.affectedRows === 0) {

                duplicate++;

            }

            else {

                imported++;

            }

            // ======================================
            // Progress
            // ======================================

            if (

                imported > 0 &&

                imported % 100 === 0

            ) {

                console.log(

                    `Progress : ${imported}/${totalRows}`

                );

            }

        }

        catch (err) {

            errorCount++;

            console.error(

                `❌ Row ${rowNumber}`,

                err.message

            );

        }

    }

    // ======================================
    // Commit
    // ======================================

    await connection.commit();

    console.log("\n✅ Transaction Committed");

}

catch (err) {

    console.error("\n❌ Transaction Failed");

    console.error(err);

    await connection.rollback();

    console.log("Rollback Completed");

}

finally {

    connection.release();

    await pool.end();

}

// ======================================
// Summary
// ======================================

console.log("\n==========================================");
console.log("Import Finished");
console.log("==========================================");

console.log("Imported            :", imported);
console.log("Duplicate           :", duplicate);
console.log("Skipped             :", skipped);
console.log("Customer Not Found  :", customerNotFound);
console.log("Errors              :", errorCount);

console.log("==========================================");