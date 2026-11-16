
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import ejs from "ejs";
import puppeteer from "puppeteer";

// =====================================
// __dirname สำหรับ ES Module
// =====================================

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// =====================================
// Generate Invoice PDF
// =====================================

export async function generateInvoicePDF(bills) {
    // ตรวจสอบข้อมูลใบแจ้งหนี้
    if (!Array.isArray(bills)) {
        throw new Error("ข้อมูลใบแจ้งหนี้ไม่ถูกต้อง");
    }

    if (bills.length === 0) {
        throw new Error("ไม่พบข้อมูลใบแจ้งหนี้");
    }

    // ตรวจสอบไฟล์ Template
    const templatePath = path.join(
        __dirname,
        "../templates/invoice.ejs"
    );

    if (!fs.existsSync(templatePath)) {
        throw new Error(
            `ไม่พบไฟล์ invoice.ejs ที่ ${templatePath}`
        );
    }

    // อ่าน Template
    const template = fs.readFileSync(
        templatePath,
        "utf8"
    );

    // Render HTML จาก EJS
    const html = ejs.render(template, { bills });

    // เปิด Chrome ผ่าน Puppeteer
    const browser = await puppeteer.launch({
        headless: true,
        args: [
            "--no-sandbox",
            "--disable-setuid-sandbox"
        ]
    });

    try {
        const page = await browser.newPage();

        // กำหนด Timeout เป็น 60 วินาที
        page.setDefaultNavigationTimeout(60000);
        page.setDefaultTimeout(60000);

        // โหลด HTML โดยไม่รอให้เครือข่ายเงียบสนิท
        await page.setContent(html, {
            waitUntil: "load",
            timeout: 60000
        });

        // สร้าง PDF ขนาด A4
        const pdf = await page.pdf({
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

    } finally {
        // ปิด Chrome เสมอ แม้เกิดข้อผิดพลาด
        await browser.close();
    }
}
