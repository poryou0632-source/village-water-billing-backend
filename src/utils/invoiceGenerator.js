// src/utils/invoiceGenerator.js

import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import ejs from "ejs";
import puppeteer from "puppeteer";


// =====================================
// __dirname สำหรับ ES Module
// =====================================

const __filename =
    fileURLToPath(import.meta.url);

const __dirname =
    path.dirname(__filename);


// =====================================
// Generate Invoice PDF
// =====================================

export async function generateInvoicePDF(bills) {

    if (!Array.isArray(bills)) {

        throw new Error(
            "ข้อมูลใบแจ้งหนี้ไม่ถูกต้อง"
        );

    }

    if (bills.length === 0) {

        throw new Error(
            "ไม่พบข้อมูลใบแจ้งหนี้"
        );

    }


    // =====================================
    // Invoice Template
    // =====================================

    const templatePath =
        path.join(
            __dirname,
            "../templates/invoice.ejs"
        );


    if (!fs.existsSync(templatePath)) {

        throw new Error(
            `ไม่พบไฟล์ invoice.ejs ที่ ${templatePath}`
        );

    }


    // =====================================
    // Read Template
    // =====================================

    const template =
        fs.readFileSync(
            templatePath,
            "utf8"
        );


    // =====================================
    // Render EJS
    // =====================================

    const html =
        ejs.render(
            template,
            {
                bills
            }
        );


    // =====================================
    // Launch Puppeteer
    // =====================================

    const browser =
        await puppeteer.launch({

            headless: true,

            args: [
                "--no-sandbox",
                "--disable-setuid-sandbox"
            ]

        });


    try {

        const page =
            await browser.newPage();


        // =====================================
        // A4
        // =====================================

        await page.setContent(
            html,
            {
                waitUntil:
                    "networkidle0"
            }
        );


        // =====================================
        // Generate PDF
        // =====================================

        const pdf =
            await page.pdf({

                format: "A4",

                printBackground: true,

                preferCSSPageSize: true,

                margin: {

                    top: "10mm",

                    right: "10mm",

                    bottom: "10mm",

                    left: "10mm"

                }

            });


        return pdf;

    }

    finally {

        await browser.close();

    }

}