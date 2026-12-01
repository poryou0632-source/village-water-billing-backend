import { pool } from "../config/db.js";

export async function generateNextMonth(fromMonth, toMonth) {
  console.log("================================");
  console.log("GENERATE MONTH SERVICE CALLED");
  console.log("From Month:", fromMonth);
  console.log("To Month:", toMonth);
  console.log("================================");

  // ตรวจสอบรูปแบบเดือนทั้งสองค่า
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(fromMonth || "")) {
    throw new Error("รูปแบบเดือนเริ่มต้นต้องเป็น YYYY-MM");
  }

  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(toMonth || "")) {
    throw new Error("รูปแบบเดือนเป้าหมายต้องเป็น YYYY-MM");
  }

  if (toMonth <= fromMonth) {
    throw new Error("เดือนเป้าหมายต้องอยู่หลังเดือนเริ่มต้น");
  }

  const targetDate = `${toMonth}-01`;
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    /*
      ใช้รายการอ่านที่ยืนยันแล้วของเดือนก่อนหน้าเป็นฐาน
      รองรับ Confirmed (รายการตั้งต้นมิเตอร์ใหม่เดือน ต.ค.)
      และ Historical (ข้อมูลย้อนหลังที่ถูกเก็บไว้)
      ไม่ใช้ Verified อย่างเดียว เพราะสถานะนี้ไม่มีใน ENUM
      ของ meter_readings schema ที่ผู้ใช้ให้ไว้
    */
    const [rows] = await connection.query(
      `
      SELECT
        m.MeterID,
        prev.CurrentReading AS PreviousReading
      FROM meters m

      INNER JOIN (
        SELECT
          mr.MeterID,
          mr.CurrentReading,
          mr.ReadingMonth
        FROM meter_readings mr
        INNER JOIN (
          SELECT
            MeterID,
            MAX(ReadingMonth) AS LastReadingMonth
          FROM meter_readings
          WHERE
            Status IN ('Confirmed', 'Historical')
            AND CurrentReading IS NOT NULL
            AND ReadingMonth < STR_TO_DATE(?, '%Y-%m-%d')
          GROUP BY MeterID
        ) latest
          ON mr.MeterID = latest.MeterID
          AND mr.ReadingMonth = latest.LastReadingMonth
          AND mr.Status IN ('Confirmed', 'Historical')
          AND mr.CurrentReading IS NOT NULL
      ) prev
        ON m.MeterID = prev.MeterID

      WHERE m.Status = 'Active'
        AND NOT EXISTS (
          SELECT 1
          FROM meter_readings existing
          WHERE existing.MeterID = m.MeterID
            AND existing.ReadingMonth = STR_TO_DATE(?, '%Y-%m-%d')
        )

      ORDER BY m.MeterID
      `,
      [targetDate, targetDate]
    );

    let created = 0;

    for (const row of rows) {
      await connection.query(
        `
        INSERT INTO meter_readings (
          MeterID,
          ReadingMonth,
          PreviousReading,
          CurrentReading,
          UsageUnit,
          ReadingDate,
          ReaderID,
          Status
        )
        VALUES (?, STR_TO_DATE(?, '%Y-%m-%d'), ?, NULL, NULL, NULL, NULL, 'Pending')
        `,
        [
          row.MeterID,
          targetDate,
          row.PreviousReading
        ]
      );

      created++;
    }

    await connection.commit();

    return {
      success: true,
      fromMonth,
      toMonth,
      created,
      message: `สร้างรายการจดมิเตอร์เดือน ${toMonth} จำนวน ${created} รายการ`
    };

  } catch (err) {
    await connection.rollback();
    throw err;

  } finally {
    connection.release();
  }
}
