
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
    "slip_ocr_worker.py"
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

const OCR_TIMEOUT = Number(
    process.env.SLIP_OCR_TIMEOUT_MS || 120000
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
    reason = "Python Slip OCR worker stopped"
) {
    const oldWorker = worker;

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
// START PERSISTENT WORKER
// ============================================================

function startWorker() {
    if (
        worker &&
        worker.exitCode === null &&
        !worker.killed
    ) {
        return worker;
    }

    console.log("[Slip OCR] Starting Python worker");
    console.log("[Slip OCR] Python:", PYTHON_COMMAND);
    console.log("[Slip OCR] Script:", OCR_SCRIPT);

    const child = spawn(
        PYTHON_COMMAND,
        [OCR_SCRIPT],
        {
            cwd: BACKEND_ROOT,
            windowsHide: true,
            stdio: ["pipe", "pipe", "pipe"]
        }
    );

    worker = child;

    const reader = readline.createInterface({
        input: child.stdout
    });

    // stdout: JSON only
    reader.on("line", (line) => {
        if (worker !== child) {
            return;
        }

        let result;

        try {
            result = JSON.parse(line);
        } catch (error) {
            console.error(
                "[Slip OCR] Invalid JSON response:",
                line
            );

            return;
        }

        if (!pendingResolve) {
            console.warn(
                "[Slip OCR] Unexpected response ignored"
            );

            return;
        }

        const resolve = pendingResolve;

        clearPending();

        resolve(result);
    });

    // stderr: Python logs
    child.stderr.on("data", (data) => {
        const message = data.toString().trim();

        if (message) {
            console.log(`[Python Slip OCR] ${message}`);
        }
    });

    child.on("error", (error) => {
        console.error(
            "[Slip OCR] Worker error:",
            error
        );

        if (worker === child) {
            stopWorker(error.message);
        }
    });

    child.on("close", (code) => {
        reader.close();

        if (worker === child) {
            stopWorker(
                `Python Slip OCR worker exited with code ${code}`
            );

            console.warn(
                `[Slip OCR] Worker closed: ${code}`
            );
        }
    });

    return child;
}

// ============================================================
// RUN ONE REQUEST
// ============================================================

async function runOneRequest(imagePath) {
    if (!imagePath) {
        throw new Error("ไม่พบ path ของรูปสลิป");
    }

    const absoluteImagePath = path.resolve(imagePath);

    await fs.access(OCR_SCRIPT);
    await fs.access(absoluteImagePath);

    const child = startWorker();

    if (
        !child.stdin ||
        !child.stdin.writable
    ) {
        if (worker === child) {
            stopWorker(
                "Python Slip OCR stdin is not writable"
            );
        }

        throw new Error(
            "Python Slip OCR worker ไม่พร้อมใช้งาน"
        );
    }

    const resultPromise = new Promise(
        (resolve, reject) => {
            pendingResolve = resolve;
            pendingReject = reject;

            requestTimer = setTimeout(() => {
                console.error("[Slip OCR] Timeout");

                if (worker === child) {
                    stopWorker("Python Slip OCR timeout");
                }
            }, OCR_TIMEOUT);

            const request = JSON.stringify({
                imagePath: absoluteImagePath
            });

            child.stdin.write(
                `${request}\n`,
                (error) => {
                    if (!error) {
                        return;
                    }

                    if (worker === child) {
                        stopWorker(error.message);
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

    const result = await resultPromise;

    if (!result || typeof result !== "object") {
        throw new Error(
            "Python Slip OCR returned invalid result"
        );
    }

    if (result.status === "ERROR") {
        throw new Error(
            result.message || "Python Slip OCR failed"
        );
    }

    console.log(
        "[Slip OCR] Completed:",
        {
            success: result.success,
            status: result.status,
            confidence: result.data?.ocrConfidence
        }
    );

    return result;
}

// ============================================================
// PUBLIC FUNCTION
// ============================================================

export function runPythonSlipOCR(imagePath) {
    const task = requestQueue.then(
        () => runOneRequest(imagePath)
    );

    requestQueue = task.catch(() => {});

    return task;
}

// ============================================================
// GRACEFUL SHUTDOWN
// ============================================================

export function stopPythonSlipOCR() {
    stopWorker(
        "Python Slip OCR worker stopped by application"
    );

    console.log(
        "[Slip OCR] Worker shutdown requested"
    );
}
