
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
    const html = ejs.render(template, {
        bills
    });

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

        // กำหนด Timeout
        page.setDefaultNavigationTimeout(60000);
        page.setDefaultTimeout(60000);

        // ตั้งค่า Viewport สำหรับเครื่องพิมพ์ 58 mm
        await page.setViewport({
            width: 219,
            height: 1000,
            deviceScaleFactor: 1
        });

        // โหลด HTML
        await page.setContent(html, {
            waitUntil: "load",
            timeout: 60000
        });

        // รอให้ฟอนต์และรูปภาพพร้อม
        await page.evaluate(async () => {
            if (document.fonts) {
                await document.fonts.ready;
            }

            const images = Array.from(
                document.images
            );

            await Promise.all(
                images.map(img => {
                    if (img.complete) {
                        return Promise.resolve();
                    }

                    return new Promise(resolve => {
                        img.onload = resolve;
                        img.onerror = resolve;
                    });
                })
            );
        });

        // สร้าง PDF ตามขนาดที่กำหนดใน CSS ของ invoice.ejs
        const pdf = await page.pdf({
            printBackground: true,
            preferCSSPageSize: true,
            displayHeaderFooter: false
        });

        return pdf;

    } finally {

        // ปิด Chrome เสมอ
        await browser.close();

    }
}
