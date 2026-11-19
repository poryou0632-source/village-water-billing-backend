
import { pool } from "../config/db.js";

export async function generateNextMonth(fromMonth, toMonth) {
  console.log("================================");
  console.log("GENERATE MONTH SERVICE CALLED");
  console.log("From Month:", fromMonth);
  console.log("To Month:", toMonth);
  console.log("================================");

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    // ตรวจสอบรูปแบบเดือน
    if (!/^\d{4}-\d{2}$/.test(toMonth)) {
      throw new Error("รูปแบบเดือนต้องเป็น YYYY-MM");
    }

    const targetDate = `${toMonth}-01`;

    // ค้นหามิเตอร์ที่มีข้อมูล Verified ล่าสุด
    // และยังไม่มีรายการของเดือนเป้าหมาย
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
            Status = 'Verified'
            AND CurrentReading IS NOT NULL
            AND ReadingMonth < ?
          GROUP BY MeterID
        ) latest
          ON mr.MeterID = latest.MeterID
          AND mr.ReadingMonth = latest.LastReadingMonth
          AND mr.Status = 'Verified'
      ) prev
        ON m.MeterID = prev.MeterID

      WHERE NOT EXISTS (
        SELECT 1
        FROM meter_readings existing
        WHERE existing.MeterID = m.MeterID
          AND existing.ReadingMonth = ?
      )

      ORDER BY m.MeterID
      `,
      [targetDate, targetDate]
    );

    let created = 0;

    // สร้างรายการจดมิเตอร์ของเดือนใหม่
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
        VALUES (?, ?, ?, NULL, NULL, NULL, NULL, 'Pending')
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
      created
    };

  } catch (err) {
    await connection.rollback();
    throw err;

  } finally {
    connection.release();
  }
}
