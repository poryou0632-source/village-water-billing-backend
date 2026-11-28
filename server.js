
// server.js — Express entry point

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
// GLOBAL MIDDLEWARE
// ========================================

app.use(express.json());


// ========================================
// HEALTH CHECK
// ========================================

app.get("/api/health", async (req, res) => {
    try {
        await testConnection();

        return res.json({
            status: "ok",
            database: "connected"
        });

    } catch (err) {
        console.error("Health Check Error:", err);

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
// เฉพาะผู้ใช้ที่ Login และ Role = Resident
// ----------------------------------------

app.use(
    "/api/resident",
    requireAuth,
    requireRole("Resident"),
    residentRoutes
);


// ----------------------------------------
// 3. CUSTOMER MANAGEMENT
// ----------------------------------------

app.use(
    "/api/customers",
    customerRoutes
);


// ----------------------------------------
// 4. METER READING
// ----------------------------------------

app.use(
    "/api/meter-readings",
    meterRoutes
);


// ----------------------------------------
// 5. METER WORKSPACE
// ----------------------------------------

app.use(
    "/api/meter-workspace",
    meterWorkspaceRoutes
);


// ----------------------------------------
// 6. BILLING MANAGEMENT
// ----------------------------------------

app.use(
    "/api/billing",
    billingRoutes
);


// ----------------------------------------
// 7. PAYMENT MANAGEMENT
// ----------------------------------------

app.use(
    "/api/payments",
    paymentRoutes
);


// ----------------------------------------
// 8. AI / OCR
// ----------------------------------------

app.use(
    "/api/ai",
    aiRoutes
);


// ----------------------------------------
// 9. OCR VERIFICATION & GROUND TRUTH
//
// ระบบตรวจสอบ OCR เดิม:
// - Pending Verifications
// - Verify Meter Reading
// - OCR Evaluation
// - Get Verification Image
//
// ระบบ Ground Truth ใหม่:
// - Get All Ground Truth Images
// - Save Ground Truth
// ----------------------------------------

app.use(
    "/api/verifications",
    verificationRoutes
);


// ----------------------------------------
// 10. METER CHANGE REQUESTS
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
