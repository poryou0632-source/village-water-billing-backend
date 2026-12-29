
/**
 * server.js
 * Express entry point
 * Smart Village Water Billing System
 */

import express from "express";
import cors from "cors";
import dotenv from "dotenv";

dotenv.config();

// ========================================
// DATABASE
// ========================================

import {
    pool,
    testConnection
} from "./src/config/db.js";

// ========================================
// NOTIFICATION SERVICE
// ========================================

import {
    notifyBillChange,
    notifyNewBill
} from "./src/services/notificationService.js";

// ========================================
// PAYMENT SLIP OCR BACKGROUND SERVICE
// ========================================

import {
    recoverPendingPaymentSlipOcrJobs
} from "./src/services/paymentSlipOcrBackgroundService.js";

// ========================================
// MIDDLEWARE
// ========================================

import {
    requireAuth,
    requireRole
} from "./src/middleware/authMiddleware.js";

import {
    errorHandler,
    notFoundHandler
} from "./src/middleware/errorHandler.js";

// ========================================
// ROUTES
// ========================================

import customerRoutes from "./src/routes/customerRoutes.js";
import meterRoutes from "./src/routes/meterRoutes.js";
import meterWorkspaceRoutes from "./src/routes/meterWorkspaceRoutes.js";
import billingRoutes from "./src/routes/billingRoutes.js";
import paymentRoutes from "./src/routes/paymentRoutes.js";
import aiRoutes from "./src/routes/aiRoutes.js";
import slipOcrEvaluationRoutes from "./src/routes/slipOcrEvaluationRoutes.js";
import meterChangeRequestRoutes from "./src/routes/meterChangeRequestRoutes.js";
import authRoutes from "./src/routes/authRoutes.js";
import residentRoutes from "./src/routes/residentRoutes.js";
import verificationRoutes from "./src/routes/verificationRoutes.js";
import lineRoutes from "./src/routes/lineRoutes.js";

// ========================================
// LINE CONTROLLER
// ========================================

import {
    handleLineWebhook
} from "./src/controllers/lineController.js";

// ========================================
// INITIALIZE EXPRESS
// ========================================

const app = express();

const PORT = process.env.PORT || 5001;

// ========================================
// NOTIFICATION SCHEDULER CONFIG
// ========================================

const NOTIFICATION_INTERVAL = 5 * 60 * 1000;
const NOTIFICATION_BATCH_SIZE = 50;

let notificationSchedulerRunning = false;
let notificationSchedulerTimer = null;

// ========================================
// PROCESS BILL CHANGE NOTIFICATIONS
// ========================================

async function processBillChangeNotifications() {
    const [rows] = await pool.execute(
        `
        SELECT LogID
        FROM bill_change_logs
        WHERE
            NotificationStatus = 'Pending'

            OR (
                NotificationStatus = 'Failed'
                AND RetryCount < 3
            )

            OR (
                NotificationStatus = 'Processing'
                AND RetryCount < 3
                AND (
                    ProcessingAt IS NULL
                    OR ProcessingAt < NOW() - INTERVAL 10 MINUTE
                )
            )

        ORDER BY CreatedAt ASC
        LIMIT ${NOTIFICATION_BATCH_SIZE}
        `
    );

    if (rows.length === 0) {
        console.log(
            "[NOTIFICATION SCHEDULER] No pending bill-change notifications."
        );
        return;
    }

    console.log(
        `[NOTIFICATION SCHEDULER] Found ${rows.length} bill-change notification(s).`
    );

    for (const row of rows) {
        try {
            const result = await notifyBillChange(row.LogID);

            console.log(
                `[NOTIFICATION SCHEDULER] Bill-change LogID ${row.LogID}: ${result.status}`
            );
        } catch (error) {
            console.error(
                `[NOTIFICATION SCHEDULER] Bill-change LogID ${row.LogID} failed:`,
                error.message
            );
        }
    }
}

// ========================================
// PROCESS NEW BILL NOTIFICATIONS
// ========================================

async function processNewBillNotifications() {
    const [rows] = await pool.execute(
        `
        SELECT BillID
        FROM bill_notification_logs
        WHERE
            NotificationStatus = 'Pending'

            OR (
                NotificationStatus = 'Failed'
                AND RetryCount < 3
            )

            OR (
                NotificationStatus = 'Processing'
                AND RetryCount < 3
                AND (
                    ProcessingAt IS NULL
                    OR ProcessingAt < NOW() - INTERVAL 10 MINUTE
                )
            )

        ORDER BY CreatedAt ASC
        LIMIT ${NOTIFICATION_BATCH_SIZE}
        `
    );

    if (rows.length === 0) {
        console.log(
            "[NOTIFICATION SCHEDULER] No pending new-bill notifications."
        );
        return;
    }

    console.log(
        `[NOTIFICATION SCHEDULER] Found ${rows.length} new-bill notification(s).`
    );

    for (const row of rows) {
        try {
            const result = await notifyNewBill(row.BillID);

            console.log(
                `[NOTIFICATION SCHEDULER] New-bill BillID ${row.BillID}: ${result.status}`
            );
        } catch (error) {
            console.error(
                `[NOTIFICATION SCHEDULER] New-bill BillID ${row.BillID} failed:`,
                error.message
            );
        }
    }
}

// ========================================
// RUN ALL NOTIFICATION QUEUES
// ========================================

async function processNotifications() {
    if (notificationSchedulerRunning) {
        console.log(
            "[NOTIFICATION SCHEDULER] Previous job is still running."
        );
        return;
    }

    notificationSchedulerRunning = true;

    try {
        try {
            await processBillChangeNotifications();
        } catch (error) {
            console.error(
                "[NOTIFICATION SCHEDULER] Bill-change queue error:",
                error.message
            );
        }

        try {
            await processNewBillNotifications();
        } catch (error) {
            console.error(
                "[NOTIFICATION SCHEDULER] New-bill queue error:",
                error.message
            );
        }
    } finally {
        notificationSchedulerRunning = false;
    }
}

// ========================================
// START NOTIFICATION SCHEDULER
// ========================================

function startNotificationScheduler() {
    if (notificationSchedulerTimer) {
        return;
    }

    console.log(
        "[NOTIFICATION SCHEDULER] Started. Interval: 5 minutes."
    );

    processNotifications();

    notificationSchedulerTimer = setInterval(
        processNotifications,
        NOTIFICATION_INTERVAL
    );
}

// ========================================
// CORS CONFIGURATION
// ========================================

const allowedOrigins = (
    process.env.CORS_ORIGIN || "http://localhost:5173"
)
    .split(",")
    .map(origin => origin.trim());

app.use(cors({
    origin: allowedOrigins
}));

// ========================================
// LINE OA WEBHOOK
// ต้องอยู่ก่อน express.json()
// ========================================

app.post(
    "/api/line/webhook",
    express.raw({
        type: "application/json"
    }),
    handleLineWebhook
);

// ========================================
// GLOBAL JSON MIDDLEWARE
// ========================================

app.use(express.json());

// ========================================
// HEALTH CHECK
// GET /api/health
// ========================================

app.get("/api/health", async (req, res) => {
    try {
        await testConnection();

        return res.json({
            status: "ok",
            database: "connected"
        });
    } catch (err) {
        console.error(
            "Health Check Error:",
            err
        );

        return res.status(500).json({
            status: "error",
            database: "disconnected",
            message: err.message
        });
    }
});

// ========================================
// API ROUTES
// ========================================

app.use("/api/auth", authRoutes);

app.use(
    "/api/resident",
    requireAuth,
    requireRole("Resident"),
    residentRoutes
);

app.use("/api/line", lineRoutes);

app.use("/api/customers", customerRoutes);

app.use("/api/meter-readings", meterRoutes);

app.use("/api/meter-workspace", meterWorkspaceRoutes);

app.use("/api/billing", billingRoutes);

app.use("/api/payments", paymentRoutes);

app.use("/api/ai", aiRoutes);

app.use("/api/ai/slip-ocr-evaluation", slipOcrEvaluationRoutes);

app.use("/api/verifications", verificationRoutes);

app.use("/api/meter-change-requests", meterChangeRequestRoutes);

// ========================================
// ERROR HANDLING
// ========================================

app.use(notFoundHandler);
app.use(errorHandler);

// ========================================
// START SERVER
// ========================================

app.listen(PORT, async () => {
    console.log(
        `Village Water Billing API running at http://localhost:${PORT}`
    );

    console.log(
        "LINE Webhook endpoint: /api/line/webhook"
    );

    console.log(
        "LINE Account API: /api/line"
    );

    startNotificationScheduler();

    try {
        await testConnection();

        console.log(
            "Connected to TiDB Cloud successfully."
        );

        // ========================================
        // RECOVER PAYMENT SLIP OCR JOBS
        // ========================================

        await recoverPendingPaymentSlipOcrJobs();

        console.log(
            "[Payment Slip OCR] Recovery initialization completed."
        );

    } catch (err) {
        console.error(
            "Server startup database/OCR initialization error:",
            err.message
        );
    }
});
