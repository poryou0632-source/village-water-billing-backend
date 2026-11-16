import ExcelJS from "exceljs";
import { pool } from "../src/config/db.js";

async function importCustomers() {

    try {

        console.log("======================================");
        console.log("Customer Import Started");
        console.log("======================================");

        // ==============================
        // Load Excel
        // ==============================

        const workbook = new ExcelJS.Workbook();

        await workbook.xlsx.readFile("./data/customer_master.xlsx");

        const worksheet = workbook.getWorksheet(1);

        console.log(`Sheet : ${worksheet.name}`);
        console.log(`Rows  : ${worksheet.rowCount - 1}`);

        let imported = 0;
        let skipped = 0;
        let failed = 0;

        // ==============================
        // Import
        // ==============================

        for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber++) {

            const row = worksheet.getRow(rowNumber);

            const customerCode = row.getCell(1).text.trim();
            const customerName = row.getCell(2).text.trim();

            if (!customerCode) {

                skipped++;
                continue;

            }

            try {

                await pool.query(

                    `
                    INSERT INTO customers
                    (
                        CustomerCode,
                        CustomerName,
                        HouseNo,
                        MeterNo,
                        Phone,
                        Status
                    )
                    VALUES
                    (
                        ?, ?, ?, ?, ?, ?
                    )
                    `,

                    [

                        customerCode,
                        customerName,
                        null,
                        null,
                        null,
                        "Active"

                    ]

                );

                imported++;

                console.log(
                    `✅ Imported : ${customerCode}`
                );

            }

            catch (err) {

                if (err.code === "ER_DUP_ENTRY") {

                    skipped++;

                    console.log(
                        `⚠ Skip Duplicate : ${customerCode}`
                    );

                }

                else {

                    failed++;

                    console.log(
                        `❌ Error : ${customerCode}`
                    );

                    console.log(err.message);

                }

            }

        }

        console.log("");
        console.log("======================================");
        console.log("Import Completed");
        console.log("======================================");
        console.log(`Imported : ${imported}`);
        console.log(`Skipped  : ${skipped}`);
        console.log(`Failed   : ${failed}`);
        console.log("======================================");

    }

    catch (err) {

        console.error("Import Failed");
        console.error(err);

    }

    finally {

        await pool.end();

    }

}

importCustomers();