// src/services/pythonOcrService.js

import { spawn } from "child_process";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

// =========================================================
// Path
// =========================================================

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Backend root
const BACKEND_ROOT = path.resolve(__dirname, "../../");

// Python OCR script
const OCR_SCRIPT = path.join(
    BACKEND_ROOT,
    "ai",
    "meter_ocr_service.py"
);



/**
 * Python executable
 * Windows: use the project's PaddleOCR virtual environment.
 * Linux/Render: use the Python executable from the environment.
 */
const PYTHON_COMMAND = process.env.PYTHON_COMMAND || (
    process.platform === "win32"
        ? path.join(
            BACKEND_ROOT,
            "paddle-env",
            "Scripts",
            "python.exe"
        )
        : "python3"
);


// =========================================================
// Run Python OCR
// =========================================================

export async function runPythonMeterOCR(imagePath) {

    if (!imagePath) {
        throw new Error("ไม่พบ path ของรูปภาพ");
    }

    console.log("========================================");
    console.log("🐍 START PYTHON OCR");
    console.log("========================================");

    console.log("Python:", PYTHON_COMMAND);
    console.log("OCR Script:", OCR_SCRIPT);
    console.log("Image:", imagePath);

    // -------------------------------------------------------
    // ตรวจสอบว่า OCR script มีอยู่จริง
    // -------------------------------------------------------

    try {

        await fs.access(OCR_SCRIPT);

    } catch (error) {

        throw new Error(
            `ไม่พบ Python OCR script: ${OCR_SCRIPT}`
        );
    }

    // -------------------------------------------------------
    // เรียก Python
    // -------------------------------------------------------

    return new Promise((resolve, reject) => {

        const pythonProcess = spawn(
            PYTHON_COMMAND,
            [
                OCR_SCRIPT,
                imagePath
            ],
            {
                cwd: BACKEND_ROOT,

                windowsHide: true
            }
        );

        let stdout = "";
        let stderr = "";

        // ---------------------------------------------------
        // Python stdout
        // ---------------------------------------------------

        pythonProcess.stdout.on(
            "data",
            (data) => {

                const text = data.toString();

                stdout += text;

                console.log(
                    `[Python] ${text.trim()}`
                );
            }
        );

        // ---------------------------------------------------
        // Python stderr
        // ---------------------------------------------------

        pythonProcess.stderr.on(
            "data",
            (data) => {

                const text = data.toString();

                stderr += text;

                console.error(
                    `[Python ERROR] ${text.trim()}`
                );
            }
        );

        // ---------------------------------------------------
        // Process error
        // ---------------------------------------------------

        pythonProcess.on(
            "error",
            (error) => {

                console.error(
                    "❌ Cannot start Python:",
                    error
                );

                reject(error);
            }
        );

        // ---------------------------------------------------
        // Process finished
        // ---------------------------------------------------

        pythonProcess.on(
            "close",
            async (code) => {

                console.log(
                    `🐍 Python process exited with code: ${code}`
                );

                if (code !== 0) {

                    reject(
                        new Error(
                            `Python OCR failed with code ${code}\n${stderr}`
                        )
                    );

                    return;
                }

                // ------------------------------------------------
                // Python script saves result JSON
                // next to image
                // ------------------------------------------------

                const imageDir =
                    path.dirname(imagePath);

                const resultPath =
                    path.join(
                        imageDir,
                        "meter_ocr_result.json"
                    );

                try {

                    const resultText =
                        await fs.readFile(
                            resultPath,
                            "utf8"
                        );

                    const result =
                        JSON.parse(resultText);

                    console.log(
                        "✅ Python OCR result loaded"
                    );

                    console.log(
                        result
                    );

                    resolve(result);

                } catch (error) {

                    reject(
                        new Error(
                            `ไม่สามารถอ่านผล OCR JSON: ${error.message}`
                        )
                    );
                }
            }
        );
    });
}