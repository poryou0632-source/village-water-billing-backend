// src/services/pythonOcrService.js
// Persistent Python OCR worker: starts Python once and reuses the loaded model.

import { spawn } from "child_process";
import fs from "fs/promises";
import path from "path";
import readline from "readline";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BACKEND_ROOT = path.resolve(__dirname, "../../");
const OCR_SCRIPT = path.join(BACKEND_ROOT, "ai", "meter_ocr_service.py");

const PYTHON_COMMAND = process.env.PYTHON_COMMAND || (
  process.platform === "win32"
    ? path.join(BACKEND_ROOT, "paddle-env", "Scripts", "python.exe")
    : "python3"
);

let worker = null;
let workerReady = false;
let pendingResolve = null;
let pendingReject = null;
let requestQueue = Promise.resolve();
let stdoutReader = null;

function stopWorker(reason = "Python OCR worker stopped") {
  const oldWorker = worker;
  worker = null;
  workerReady = false;
  stdoutReader = null;
  if (pendingReject) {
    pendingReject(new Error(reason));
    pendingResolve = null;
    pendingReject = null;
  }
  if (oldWorker && !oldWorker.killed) oldWorker.kill();
}

function startWorker() {
  if (worker && !worker.killed) return;

  console.log("🐍 Starting persistent Python OCR worker");
  console.log("Python:", PYTHON_COMMAND);
  console.log("OCR Script:", OCR_SCRIPT);

  worker = spawn(PYTHON_COMMAND, [OCR_SCRIPT, "--worker"], {
    cwd: BACKEND_ROOT,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  workerReady = false;

  stdoutReader = readline.createInterface({ input: worker.stdout });
  stdoutReader.on("line", (line) => {
    // In worker mode, stdout contains exactly one JSON response per request.
    try {
      const result = JSON.parse(line);
      if (pendingResolve) {
        const resolve = pendingResolve;
        pendingResolve = null;
        pendingReject = null;
        workerReady = true;
        resolve(result);
      } else {
        console.log("[Python worker]", line);
      }
    } catch {
      console.log("[Python worker stdout]", line);
    }
  });

  worker.stderr.on("data", (data) => {
    const text = data.toString().trim();
    if (text) console.log(`[Python OCR] ${text}`);
    if (text.includes("Persistent OCR model ready")) workerReady = true;
  });

  worker.on("error", (error) => {
    console.error("❌ Cannot start Python OCR worker:", error);
    stopWorker(error.message);
  });

  worker.on("close", (code) => {
    console.warn(`Python OCR worker exited with code ${code}`);
    stopWorker(`Python OCR worker exited with code ${code}`);
  });
}

async function runOneRequest(imagePath) {
  if (!imagePath) throw new Error("ไม่พบ path ของรูปภาพ");
  await fs.access(OCR_SCRIPT);
  await fs.access(imagePath);

  startWorker();

  // The queue ensures only one request is in-flight on this JSON-lines worker.
  const resultPromise = new Promise((resolve, reject) => {
    const deadline = setTimeout(() => {
      if (pendingReject) {
        pendingResolve = null;
        pendingReject = null;
        reject(new Error("Python OCR timeout: ไม่ได้รับผลภายใน 120 วินาที"));
      }
    }, 120000);

    pendingResolve = (result) => {
      clearTimeout(deadline);
      resolve(result);
    };
    pendingReject = (error) => {
      clearTimeout(deadline);
      reject(error);
    };

    worker.stdin.write(`${JSON.stringify({ imagePath })}\n`, (error) => {
      if (error) {
        clearTimeout(deadline);
        pendingResolve = null;
        pendingReject = null;
        reject(error);
      }
    });
  });

  const result = await resultPromise;
  if (result?.status === "ERROR") throw new Error(result.error || "Python OCR failed");
  console.log("✅ Persistent Python OCR result loaded", {
    status: result?.status,
    blackDigits: result?.blackDigits,
    confidence: result?.confidence,
  });
  return result;
}

export function runPythonMeterOCR(imagePath) {
  const task = requestQueue.then(() => runOneRequest(imagePath));
  // Keep the queue usable after an individual request fails.
  requestQueue = task.catch(() => {});
  return task;
}

// Optional graceful shutdown hook for server.js if desired.
export function stopPythonMeterOCR() {
  stopWorker("Python OCR worker stopped by application");
}
