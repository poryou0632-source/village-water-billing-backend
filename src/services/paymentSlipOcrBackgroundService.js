
import fs from "fs/promises";
import os from "os";
import path from "path";
import crypto from "crypto";

import {
    getPaymentSlipFromGoogleDrive
} from "./googleDriveService.js";

import {
    runSlipOCREvaluation
} from "./slipOcrEvaluationService.js";

import {
    updatePaymentSlipOcrStatus,
    savePaymentSlipOcrResult,
    getPendingPaymentSlipOcrJobs,
    resetInterruptedPaymentSlipOcrJobs
} from "./paymentSlipOcrService.js";

// ============================================================
// CONFIGURATION
// ============================================================

const TEMP_DIR = path.join(
    os.tmpdir(),
    "smart-village-payment-slip-ocr"
);

const MAX_CONCURRENT_JOBS = 1;

let activeJobs = 0;
let queue = Promise.resolve();
let initialized = false;

// ============================================================
// PROCESS ONE PAYMENT SLIP
// ============================================================

async function processPaymentSlipOcr(
    paymentID,
    googleDriveFileID
) {
    let tempFilePath = null;

    try {
        console.log("[Payment Slip OCR] Starting:", paymentID);

        await updatePaymentSlipOcrStatus(
            paymentID,
            "Processing"
        );

        const image = await getPaymentSlipFromGoogleDrive(
            googleDriveFileID
        );

        await fs.mkdir(TEMP_DIR, {
            recursive: true,
            mode: 0o700
        });

        const extension = {
            "image/jpeg": ".jpg",
            "image/png": ".png",
            "image/webp": ".webp"
        }[image.mimeType];

        if (!extension) {
            throw new Error("Unsupported payment slip image type");
        }

        tempFilePath = path.join(
            TEMP_DIR,
            `${paymentID}-${crypto.randomUUID()}${extension}`
        );

        await fs.writeFile(
            tempFilePath,
            image.buffer,
            { mode: 0o600 }
        );

        const ocrResult = await runSlipOCREvaluation(
            tempFilePath
        );

        await savePaymentSlipOcrResult(
            paymentID,
            ocrResult
        );

        console.log("[Payment Slip OCR] Completed:", {
            paymentID,
            status: ocrResult.status
        });

        return ocrResult;

    } catch (error) {
        console.error(
            "[Payment Slip OCR] Failed:",
            paymentID,
            error
        );

        try {
            await updatePaymentSlipOcrStatus(
                paymentID,
                "Failed",
                error.message
            );
        } catch (databaseError) {
            console.error(
                "[Payment Slip OCR] Failed to update status:",
                databaseError
            );
        }

        return null;

    } finally {
        if (tempFilePath) {
            try {
                await fs.unlink(tempFilePath);
            } catch (error) {
                if (error.code !== "ENOENT") {
                    console.error(
                        "[Payment Slip OCR] Temp cleanup failed:",
                        error
                    );
                }
            }
        }
    }
}

// ============================================================
// QUEUE PAYMENT SLIP OCR
// ============================================================

export function enqueuePaymentSlipOcr(
    paymentID,
    googleDriveFileID
) {
    const task = queue.then(
        () => processPaymentSlipOcr(
            paymentID,
            googleDriveFileID
        )
    );

    queue = task.catch((error) => {
        console.error(
            "[Payment Slip OCR] Queue error:",
            error
        );
    });

    return task;
}

// ============================================================
// RECOVER PENDING JOBS
// ============================================================

export async function recoverPendingPaymentSlipOcrJobs() {
    if (initialized) {
        return;
    }

    initialized = true;

    try {
        await fs.mkdir(TEMP_DIR, {
            recursive: true,
            mode: 0o700
        });

        await resetInterruptedPaymentSlipOcrJobs();

        const jobs = await getPendingPaymentSlipOcrJobs(100);

        console.log(
            `[Payment Slip OCR] Recovery jobs: ${jobs.length}`
        );

        for (const job of jobs) {
            enqueuePaymentSlipOcr(
                job.PaymentID,
                job.GoogleDriveFileID
            );
        }

    } catch (error) {
        initialized = false;

        console.error(
            "[Payment Slip OCR] Recovery failed:",
            error
        );
    }
}
