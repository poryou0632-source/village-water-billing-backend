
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

import { testConnection } from "./src/config/db.js";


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
//
// IMPORTANT:
// ต้องอยู่ก่อน express.json()
// เพราะ LINE Signature ต้องตรวจสอบ
// จาก Raw Request Body ต้นฉบับ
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


// ----------------------------------------
// 1. AUTHENTICATION
// ----------------------------------------

app.use(
    "/api/auth",
    authRoutes
);


// ----------------------------------------
// 2. RESIDENT API
//
// เฉพาะผู้ใช้ที่ Login
// และ Role = Resident
// ----------------------------------------

app.use(
    "/api/resident",
    requireAuth,
    requireRole("Resident"),
    residentRoutes
);


// ----------------------------------------
// 3. LINE ACCOUNT MANAGEMENT
//
// POST   /api/line/link-token
// GET    /api/line/status
// DELETE /api/line/unlink
//
// Middleware อยู่ใน lineRoutes.js
// ----------------------------------------

app.use(
    "/api/line",
    lineRoutes
);


// ----------------------------------------
// 4. CUSTOMER MANAGEMENT
// ----------------------------------------

app.use(
    "/api/customers",
    customerRoutes
);


// ----------------------------------------
// 5. METER READING
// ----------------------------------------

app.use(
    "/api/meter-readings",
    meterRoutes
);


// ----------------------------------------
// 6. METER WORKSPACE
// ----------------------------------------

app.use(
    "/api/meter-workspace",
    meterWorkspaceRoutes
);


// ----------------------------------------
// 7. BILLING MANAGEMENT
// ----------------------------------------

app.use(
    "/api/billing",
    billingRoutes
);


// ----------------------------------------
// 8. PAYMENT MANAGEMENT
// ----------------------------------------

app.use(
    "/api/payments",
    paymentRoutes
);


// ----------------------------------------
// 9. AI / OCR
// ----------------------------------------

app.use(
    "/api/ai",
    aiRoutes
);


// ----------------------------------------
// 10. OCR VERIFICATION & GROUND TRUTH
// ----------------------------------------

app.use(
    "/api/verifications",
    verificationRoutes
);


// ----------------------------------------
// 11. METER CHANGE REQUESTS
// ----------------------------------------

app.use(
    "/api/meter-change-requests",
    meterChangeRequestRoutes
);


// ========================================
// ERROR HANDLING
// ========================================

// จัดการ API ที่ไม่มี Route รองรับ
app.use(notFoundHandler);

// จัดการ Error จากระบบทั้งหมด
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

    try {

        await testConnection();

        console.log(
            "Connected to TiDB Cloud successfully."
        );

    } catch (err) {

        console.error(
            "Could not connect to TiDB Cloud:",
            err.message
        );

    }

});
