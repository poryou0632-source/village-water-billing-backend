
import { pool } from "../config/db.js";

/**
 * Generate meter reading records for the next month.
 *
 * Rules:
 * 1. Generate records for every Active meter.
 * 2. PreviousReading uses the latest Confirmed/Historical reading
 *    before the target month.
 * 3. If no previous reading exists, PreviousReading is NULL.
 * 4. New records are created with Pending status.
 * 5. Existing records are not duplicated or overwritten.
 */
export async function generateNextMonth(fromMonth, toMonth) {
  console.log("[generateNextMonth] Start:", {
    fromMonth,
    toMonth,
  });

  // Validate month format: YYYY-MM
  const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;

  if (
    typeof fromMonth !== "string" ||
    typeof toMonth !== "string" ||
    !monthPattern.test(fromMonth) ||
    !monthPattern.test(toMonth)
  ) {
    throw new Error("Invalid month format. Expected YYYY-MM.");
  }

  // Validate that target month is after source month
  if (toMonth <= fromMonth) {
    throw new Error("toMonth must be later than fromMonth.");
  }

  const targetDate = `${toMonth}-01`;

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    /*
     * Select all Active meters.
     *
     * LEFT JOIN is important:
     * Meters without previous readings must also be included.
     */
    const [meters] = await connection.query(
      `
      SELECT
        m.MeterID,
        prev.CurrentReading AS PreviousReading

      FROM meters m

      LEFT JOIN (
        SELECT
          mr.MeterID,
          mr.CurrentReading

        FROM meter_readings mr

        INNER JOIN (
          SELECT
            MeterID,
            MAX(ReadingMonth) AS LastReadingMonth

          FROM meter_readings

          WHERE Status IN ('Confirmed', 'Historical')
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

    /*
     * Create Pending records.
     *
     * PreviousReading can be NULL when no previous
     * Confirmed/Historical reading exists.
     */
    for (const meter of meters) {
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
        VALUES (
          ?,
          STR_TO_DATE(?, '%Y-%m-%d'),
          ?,
          NULL,
          NULL,
          NULL,
          NULL,
          'Pending'
        )
        `,
        [
          meter.MeterID,
          targetDate,
          meter.PreviousReading ?? null,
        ]
      );

      created++;
    }

    await connection.commit();

    const result = {
      success: true,
      fromMonth,
      toMonth,
      created,
      message:
        created > 0
          ? `Generated ${created} pending meter readings for ${toMonth}.`
          : `No new meter readings needed for ${toMonth}.`,
    };

    console.log("[generateNextMonth] Completed:", result);

    return result;
  } catch (error) {
    await connection.rollback();

    console.error("[generateNextMonth] Failed:", error);

    throw error;
  } finally {
    connection.release();
  }
}
