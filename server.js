
// server.js — Express entry point

import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import crypto from "node:crypto";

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
// LINE OA WEBHOOK
// ต้องอยู่ก่อน express.json()
// เพื่ออ่าน Raw Request Body
// ========================================

app.post(
    "/api/line/webhook",
    express.raw({ type: "application/json" }),
    (req, res) => {

        try {

            const channelSecret = process.env.LINE_CHANNEL_SECRET;

            // ตรวจสอบว่าตั้งค่า Channel Secret แล้วหรือยัง
            if (!channelSecret) {
                console.error(
                    "LINE Webhook Error: LINE_CHANNEL_SECRET is missing."
                );

                return res.status(500).json({
                    success: false,
                    message: "LINE configuration is missing."
                });
            }

            // รับ Signature จาก LINE
            const signature = req.headers["x-line-signature"];

            if (!signature || !Buffer.isBuffer(req.body)) {
                return res.status(401).json({
                    success: false,
                    message: "Invalid LINE webhook request."
                });
            }

            // สร้าง HMAC SHA256 จาก Raw Body
            const expectedSignature = crypto
                .createHmac("sha256", channelSecret)
                .update(req.body)
                .digest();

            // แปลง Signature ที่ได้รับจาก LINE
            let receivedSignature;

            try {
                receivedSignature = Buffer.from(
                    signature,
                    "base64"
                );
            } catch {
                return res.status(401).json({
                    success: false,
                    message: "Invalid signature."
                });
            }

            // ป้องกันการเปรียบเทียบ Buffer ที่มีความยาวต่างกัน
            if (
                receivedSignature.length !== expectedSignature.length ||
                !crypto.timingSafeEqual(
                    receivedSignature,
                    expectedSignature
                )
            ) {
                console.warn(
                    "LINE Webhook: Signature verification failed."
                );

                return res.status(401).json({
                    success: false,
                    message: "Signature verification failed."
                });
            }

            // แปลง Raw Body เป็น JSON หลังตรวจสอบ Signature ผ่านแล้ว
            const webhookData = JSON.parse(
                req.body.toString("utf8")
            );

            const events = webhookData.events || [];

            console.log(
                `LINE Webhook received: ${events.length} event(s)`
            );

            // แสดงเฉพาะประเภท Event และ LINE User ID
            // ยังไม่บันทึกข้อมูลลง Database ในขั้นตอนนี้
            for (const event of events) {

                console.log("LINE Event:", {
                    type: event.type,
                    sourceType: event.source?.type,
                    userId: event.source?.userId || null
                });

            }

            return res.status(200).send("OK");

        } catch (error) {

            console.error(
                "LINE Webhook Error:",
                error.message
            );

            return res.status(400).json({
                success: false,
                message: "Invalid webhook payload."
            });

        }

    }
);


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


// 1. AUTHENTICATION

app.use(
    "/api/auth",
    authRoutes
);


// 2. RESIDENT API

app.use(
    "/api/resident",
    requireAuth,
    requireRole("Resident"),
    residentRoutes
);


// 3. CUSTOMER MANAGEMENT

app.use(
    "/api/customers",
    customerRoutes
);


// 4. METER READING

app.use(
    "/api/meter-readings",
    meterRoutes
);


// 5. METER WORKSPACE

app.use(
    "/api/meter-workspace",
    meterWorkspaceRoutes
);


// 6. BILLING MANAGEMENT

app.use(
    "/api/billing",
    billingRoutes
);


// 7. PAYMENT MANAGEMENT

app.use(
    "/api/payments",
    paymentRoutes
);


// 8. AI / OCR

app.use(
    "/api/ai",
    aiRoutes
);


// 9. OCR VERIFICATION & GROUND TRUTH

app.use(
    "/api/verifications",
    verificationRoutes
);


// 10. METER CHANGE REQUESTS

app.use(
    "/api/meter-change-requests",
    meterChangeRequestRoutes
);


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
