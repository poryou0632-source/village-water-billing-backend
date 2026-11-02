// ============================================================
// SMART VILLAGE - PYTHON OCR SERVICE V2
// Persistent Python Worker
// ============================================================

import { spawn } from "child_process";
import fs from "fs/promises";
import path from "path";
import readline from "readline";
import { fileURLToPath } from "url";

// ============================================================
// PATH CONFIGURATION
// ============================================================

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BACKEND_ROOT = path.resolve(__dirname, "../../");

const OCR_SCRIPT = path.join(
    BACKEND_ROOT,
    "ai",
    "meter_ocr_service.py"
);

const PYTHON_COMMAND =
    process.env.PYTHON_COMMAND ||
    (
        process.platform === "win32"
            ? path.join(
                BACKEND_ROOT,
                "paddle-env",
                "Scripts",
                "python.exe"
            )
            : "python3"
    );

// ============================================================
// OCR CONFIGURATION
// ============================================================

const OCR_TIMEOUT = Number(
    process.env.OCR_TIMEOUT_MS || 120000
);

// ============================================================
// WORKER STATE
// ============================================================

let worker = null;

let pendingResolve = null;
let pendingReject = null;

let requestQueue = Promise.resolve();
let requestTimer = null;

// ============================================================
// CLEAR PENDING REQUEST
// ============================================================

function clearPending() {

    if (requestTimer) {
        clearTimeout(requestTimer);
        requestTimer = null;
    }

    pendingResolve = null;
    pendingReject = null;
}

// ============================================================
// STOP WORKER
// ============================================================

function stopWorker(
    reason = "Python OCR worker stopped"
) {

    const oldWorker = worker;

    // Detach old worker before killing it.
    // Prevent old events from affecting new worker.
    worker = null;

    const reject = pendingReject;

    clearPending();

    if (reject) {
        reject(new Error(reason));
    }

    if (
        oldWorker &&
        oldWorker.exitCode === null &&
        !oldWorker.killed
    ) {
        oldWorker.kill();
    }
}

// ============================================================
// START PERSISTENT PYTHON WORKER
// ============================================================

function startWorker() {

    if (
        worker &&
        worker.exitCode === null &&
        !worker.killed
    ) {
        return worker;
    }

    console.log("========================================");
    console.log("Starting persistent Python OCR worker");
    console.log("Python:", PYTHON_COMMAND);
    console.log("OCR Script:", OCR_SCRIPT);
    console.log("========================================");

    const child = spawn(
        PYTHON_COMMAND,
        [
            OCR_SCRIPT,
            "--worker"
        ],
        {
            cwd: BACKEND_ROOT,
            windowsHide: true,
            stdio: [
                "pipe",
                "pipe",
                "pipe"
            ]
        }
    );

    worker = child;

    // --------------------------------------------------------
    // READ PYTHON STDOUT
    // stdout must contain JSON response only.
    // --------------------------------------------------------

    const reader = readline.createInterface({
        input: child.stdout
    });

    reader.on("line", (line) => {

        // Ignore messages from an old worker.
        if (worker !== child) {
            return;
        }

        let result;

        try {

            result = JSON.parse(line);

        } catch (error) {

            console.error(
                "[Python OCR] Invalid JSON response:",
                line
            );

            return;
        }

        if (!pendingResolve) {

            console.warn(
                "[Python OCR] Unexpected response ignored"
            );

            return;
        }

        const resolve = pendingResolve;

        clearPending();

        resolve(result);
    });

    // --------------------------------------------------------
    // READ PYTHON STDERR
    // Logs and diagnostics are sent here.
    // --------------------------------------------------------

    child.stderr.on("data", (data) => {

        const message = data
            .toString()
            .trim();

        if (message) {

            console.log(
                `[Python OCR] ${message}`
            );
        }
    });

    // --------------------------------------------------------
    // PROCESS ERROR
    // --------------------------------------------------------

    child.on("error", (error) => {

        console.error(
            "Python OCR worker error:",
            error
        );

        if (worker === child) {

            stopWorker(
                error.message
            );
        }
    });

    // --------------------------------------------------------
    // PROCESS CLOSED
    // --------------------------------------------------------

    child.on("close", (code) => {

        reader.close();

        if (worker === child) {

            stopWorker(
                `Python OCR worker exited with code ${code}`
            );

            console.warn(
                `Python OCR worker closed: ${code}`
            );
        }
    });

    return child;
}

// ============================================================
// RUN ONE OCR REQUEST
// ============================================================

async function runOneRequest(imagePath) {

    if (!imagePath) {

        throw new Error(
            "ไม่พบ path ของรูปภาพ"
        );
    }

    // Verify Python script exists.
    await fs.access(OCR_SCRIPT);

    // Verify input image exists.
    await fs.access(imagePath);

    // Start or reuse persistent worker.
    const child = startWorker();

    if (
        !child.stdin ||
        !child.stdin.writable
    ) {

        if (worker === child) {

            stopWorker(
                "Python worker stdin is not writable"
            );
        }

        throw new Error(
            "Python OCR worker ไม่พร้อมใช้งาน"
        );
    }

    // --------------------------------------------------------
    // SEND REQUEST
    // --------------------------------------------------------

    const resultPromise = new Promise(
        (resolve, reject) => {

            pendingResolve = resolve;
            pendingReject = reject;

            // ------------------------------------------------
            // TIMEOUT
            // ------------------------------------------------

            requestTimer = setTimeout(() => {

                console.error(
                    "Python OCR timeout"
                );

                // Kill old worker so a late response
                // cannot be matched to a newer request.
                if (worker === child) {

                    stopWorker(
                        "Python OCR timeout"
                    );

                } else {

                    const rejectCurrent = pendingReject;

                    clearPending();

                    if (rejectCurrent) {
                        rejectCurrent(
                            new Error("Python OCR timeout")
                        );
                    }
                }

            }, OCR_TIMEOUT);

            // ------------------------------------------------
            // WRITE JSON LINE TO PYTHON
            // ------------------------------------------------

            const request = JSON.stringify({
                imagePath
            });

            child.stdin.write(
                `${request}\n`,
                (error) => {

                    if (!error) {
                        return;
                    }

                    console.error(
                        "Failed to send OCR request:",
                        error
                    );

                    if (worker === child) {

                        stopWorker(
                            error.message
                        );

                    } else {

                        const rejectCurrent = pendingReject;

                        clearPending();

                        if (rejectCurrent) {
                            rejectCurrent(error);
                        }
                    }
                }
            );
        }
    );

    // --------------------------------------------------------
    // WAIT FOR PYTHON RESPONSE
    // --------------------------------------------------------

    const result = await resultPromise;

    // --------------------------------------------------------
    // CHECK PYTHON ERROR
    // --------------------------------------------------------

    if (result?.status === "ERROR") {

        throw new Error(
            result.error || "Python OCR failed"
        );
    }

    console.log(
        "Python OCR completed:",
        {
            status: result?.status,
            blackDigits: result?.blackDigits,
            confidence: result?.confidence
        }
    );

    return result;
}

// ============================================================
// PUBLIC FUNCTION
// ============================================================

export function runPythonMeterOCR(imagePath) {

    // Queue requests to prevent multiple requests
    // from sharing one pending response.
    const task = requestQueue.then(
        () => runOneRequest(imagePath)
    );

    // Keep queue usable after an error.
    requestQueue = task.catch(() => {});

    return task;
}

// ============================================================
// GRACEFUL SHUTDOWN
// ============================================================

export function stopPythonMeterOCR() {

    stopWorker(
        "Python OCR worker stopped by application"
    );

    console.log(
        "Python OCR worker shutdown requested"
    );
}