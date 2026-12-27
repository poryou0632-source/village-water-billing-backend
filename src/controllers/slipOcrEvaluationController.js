
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";

import {
    runSlipOCREvaluation
} from "../services/slipOcrEvaluationService.js";

// ============================================================
// PATH CONFIGURATION
// ============================================================

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BACKEND_ROOT = path.resolve(__dirname, "../../");

const TEMP_DIR = path.join(
    BACKEND_ROOT,
    "uploads",
    "temp",
    "slip-ocr-evaluation"
);

// ============================================================
// MIME TYPE -> EXTENSION
// ============================================================

const ALLOWED_EXTENSIONS = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp"
};

// ============================================================
// EVALUATE SLIP OCR
// ============================================================

export async function evaluateSlipOCR(req, res) {
    let tempFilePath = null;

    try {
        // ----------------------------------------------------
        // Validate uploaded file
        // ----------------------------------------------------

        if (!req.file || !req.file.buffer) {
            return res.status(400).json({
                success: false,
                message: "กรุณาอัปโหลดภาพสลิป"
            });
        }

        const extension =
            ALLOWED_EXTENSIONS[req.file.mimetype];

        if (!extension) {
            return res.status(400).json({
                success: false,
                message: "รองรับเฉพาะ JPG, PNG และ WebP"
            });
        }

        // ----------------------------------------------------
        // Create temporary image file
        // ----------------------------------------------------

        await fs.mkdir(TEMP_DIR, {
            recursive: true
        });

        const fileName =
            `slip-evaluation-${crypto.randomUUID()}${extension}`;

        tempFilePath = path.join(
            TEMP_DIR,
            fileName
        );

        await fs.writeFile(
            tempFilePath,
            req.file.buffer,
            { flag: "wx", mode: 0o600 }
        );

        // ----------------------------------------------------
        // Run Python Slip OCR Worker
        // ----------------------------------------------------

        const result = await runSlipOCREvaluation(
            tempFilePath
        );

        // ----------------------------------------------------
        // Return OCR result
        // ----------------------------------------------------

        return res.status(200).json({
            success: true,
            message: "ประมวลผล Slip OCR สำเร็จ",
            result: {
                status: result.status,
                data: result.data,
                ocr: result.ocr
            }
        });

    } catch (error) {
        console.error(
            "[Slip OCR Evaluation Controller]",
            error
        );

        return res.status(500).json({
            success: false,
            message:
                error.message ||
                "เกิดข้อผิดพลาดในการประเมิน OCR"
        });

    } finally {
        // ----------------------------------------------------
        // Always delete temporary image
        // ----------------------------------------------------

        if (tempFilePath) {
            try {
                await fs.unlink(tempFilePath);

                console.log(
                    "[Slip OCR Evaluation] Temporary image deleted"
                );

            } catch (cleanupError) {
                if (cleanupError.code !== "ENOENT") {
                    console.error(
                        "[Slip OCR Evaluation] Cleanup failed:",
                        cleanupError
                    );
                }
            }
        }
    }
}
