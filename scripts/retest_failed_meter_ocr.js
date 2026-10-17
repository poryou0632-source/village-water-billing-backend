/**
 * Smart Village - Retest old failed/review OCR images without changing live data.
 * Run from backend root: node scripts/retest_failed_meter_ocr.js
 * This script SELECTs rows only; it does not INSERT/UPDATE/DELETE database records.
 */
import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { pool } from "../src/config/db.js";
import { runPythonMeterOCR } from "../src/services/pythonOcrService.js";

const ROOT = process.cwd();
const IMAGE_ROOT = path.resolve(ROOT, "uploads", "meter-readings");
const OUTPUT_ROOT = path.resolve(ROOT, "ocr_test", "retest-results");
const RUN_ID = new Date().toISOString().replace(/[:.]/g, "-");
const RUN_DIR = path.join(OUTPUT_ROOT, RUN_ID);

function resolveStoredImagePath(storedPath) {
  if (!storedPath || typeof storedPath !== "string") return null;
  // DB normally stores paths like uploads/meter-readings/file.jpg.
  const normalized = storedPath.replace(/[\\/]+/g, path.sep);
  const absolute = path.isAbsolute(normalized)
    ? path.resolve(normalized)
    : path.resolve(ROOT, normalized);
  const rel = path.relative(IMAGE_ROOT, absolute);
  // Safety: only read files inside uploads/meter-readings.
  if (!rel || rel.startsWith(`..${path.sep}`) || rel === ".." || path.isAbsolute(rel)) {
    return null;
  }
  return absolute;
}

function csvCell(value) {
  if (value === null || value === undefined) return "";
  const s = typeof value === "object" ? JSON.stringify(value) : String(value);
  return `"${s.replaceAll('"', '""')}"`;
}

async function main() {
  await fs.mkdir(RUN_DIR, { recursive: true });
  console.log("Smart Village OCR retest (read-only DB)");
  console.log("Output:", RUN_DIR);

  // SELECT only: include failed/review attempts and attempts without an OCR value.
  const [rows] = await pool.query(`
    SELECT
      AttemptID,
      ReadingID,
      AttemptNo,
      ImagePath,
      OCRValue,
      OCRConfidence,
      AIStatus,
      IsSelected
    FROM meter_reading_attempts
    WHERE AIStatus IN ('Failed', 'Review')
       OR OCRValue IS NULL
    ORDER BY ReadingID ASC, AttemptNo ASC
  `);

  console.log(`Candidate attempts found: ${rows.length}`);
  const results = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const sourcePath = resolveStoredImagePath(row.ImagePath);
    const base = {
      AttemptID: row.AttemptID,
      ReadingID: row.ReadingID,
      AttemptNo: row.AttemptNo,
      ImagePath: row.ImagePath,
      OldOCRValue: row.OCRValue,
      OldOCRConfidence: row.OCRConfidence,
      OldAIStatus: row.AIStatus,
      IsSelected: row.IsSelected,
      NewOCRValue: null,
      NewConfidence: null,
      NewStatus: null,
      Error: null,
    };

    console.log(`[${i + 1}/${rows.length}] ReadingID=${row.ReadingID}, AttemptID=${row.AttemptID}`);

    if (!sourcePath) {
      base.Error = "ImagePath is empty or outside uploads/meter-readings; skipped for safety.";
      results.push(base);
      console.warn("  SKIP: unsafe/empty image path");
      continue;
    }

    let tempDir;
    try {
      await fs.access(sourcePath);
      tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "sv-ocr-retest-"));
      const ext = path.extname(sourcePath) || ".jpg";
      const testCopy = path.join(tempDir, `attempt_${row.AttemptID}${ext}`);
      // OCR works on a copy; original upload is never modified.
      await fs.copyFile(sourcePath, testCopy);

      const output = await runPythonMeterOCR(testCopy);
      const value = output?.meterReading ?? null;
      const confidenceRaw = output?.confidence ?? null;
      const confidence = confidenceRaw === null
        ? null
        : (Number(confidenceRaw) <= 1 ? Number(confidenceRaw) * 100 : Number(confidenceRaw));
      const status = output?.aiStatus
        ?? (value === null ? "Failed" : (output?.requiresRetake ? "Review" : "Success"));

      base.NewOCRValue = value;
      base.NewConfidence = Number.isFinite(confidence) ? Number(confidence.toFixed(2)) : null;
      base.NewStatus = status;
      base.Model = output?.model ?? null;
      base.RawResult = output;
      console.log(`  OLD=${row.OCRValue ?? "NULL"} (${row.AIStatus}); NEW=${value ?? "NULL"} (${status}); confidence=${base.NewConfidence ?? "N/A"}`);
    } catch (err) {
      base.Error = err?.stack || err?.message || String(err);
      console.error("  ERROR:", err?.message || err);
    } finally {
      if (tempDir) {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    results.push(base);
  }

  const jsonPath = path.join(RUN_DIR, "ocr_retest_results.json");
  await fs.writeFile(jsonPath, JSON.stringify({
    createdAt: new Date().toISOString(),
    source: "meter_reading_attempts SELECT only; OCR run on temporary copies",
    totalCandidates: rows.length,
    results,
  }, null, 2), "utf8");

  const columns = ["AttemptID", "ReadingID", "AttemptNo", "ImagePath", "OldOCRValue", "OldOCRConfidence", "OldAIStatus", "NewOCRValue", "NewConfidence", "NewStatus", "Error"];
  const csv = [columns.map(csvCell).join(","), ...results.map(r => columns.map(k => csvCell(r[k])).join(","))].join("\r\n");
  const csvPath = path.join(RUN_DIR, "ocr_retest_results.csv");
  await fs.writeFile(csvPath, `\uFEFF${csv}`, "utf8");

  console.log("\nFinished. No database rows were changed.");
  console.log("JSON:", jsonPath);
  console.log("CSV :", csvPath);
  console.log(`Retested successfully: ${results.filter(r => !r.Error && r.NewStatus !== null).length}/${rows.length}`);
}

main()
  .catch(err => {
    console.error("Retest failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    try { await pool.end(); } catch {}
  });
