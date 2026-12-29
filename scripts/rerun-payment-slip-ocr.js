import dotenv from 'dotenv';

dotenv.config();

import fs from 'fs/promises';
import os from 'os';
import path from 'path';

const { pool } = await import('../src/config/db.js');
const { getPaymentSlipFromGoogleDrive } = await import('../src/services/googleDriveService.js');
const { runSlipOCREvaluation } = await import('../src/services/slipOcrEvaluationService.js');
const { savePaymentSlipOcrResult } = await import('../src/services/paymentSlipOcrService.js');

const paymentID = 150001;
let tempFilePath = null;

try {
    console.log('กำลังค้นหาข้อมูลสลิป...');

    const [rows] = await pool.execute(
        `SELECT PaymentID, GoogleDriveFileID
         FROM payments
         WHERE PaymentID = ?`,
        [paymentID]
    );

    if (!rows.length || !rows[0].GoogleDriveFileID) {
        throw new Error('ไม่พบ Payment หรือ GoogleDriveFileID');
    }

    console.log('กำลังดาวน์โหลดสลิปเดิมจาก Google Drive...');

    const file = await getPaymentSlipFromGoogleDrive(
        rows[0].GoogleDriveFileID
    );

    tempFilePath = path.join(
        os.tmpdir(),
        `payment-slip-${paymentID}-${Date.now()}.jpg`
    );

    await fs.writeFile(tempFilePath, file.buffer);

    console.log('กำลังประมวลผล OCR...');

    const ocrResult = await runSlipOCREvaluation(tempFilePath);

    if (!ocrResult?.success || !ocrResult?.data) {
        throw new Error('OCR ไม่สำเร็จ: ' + JSON.stringify(ocrResult));
    }

    console.log('\nผล OCR ที่อ่านได้');
    console.log({
        status: ocrResult.status,
        rawDateText: ocrResult.data.rawDateText,
        transferDate: ocrResult.data.transferDate,
        transferTime: ocrResult.data.transferTime
    });

    console.log('\nกำลังบันทึกผล OCR...');

    await savePaymentSlipOcrResult(paymentID, ocrResult);

    console.log('บันทึกผล OCR สำเร็จ');

} catch (error) {
    console.error('เกิดข้อผิดพลาด:', error.message);
    process.exitCode = 1;

} finally {
    if (tempFilePath) {
        await fs.unlink(tempFilePath).catch(() => {});
    }

    await pool.end();
}