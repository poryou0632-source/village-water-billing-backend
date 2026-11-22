
// server.js — Express entry point

import express from "express";
import cors from "cors";
import dotenv from "dotenv";

dotenv.config();

// Database
import { testConnection } from "./src/config/db.js";

// Middleware
import {
    requireAuth,
    requireRole
} from "./src/middleware/authMiddleware.js";

import {
    errorHandler,
    notFoundHandler
} from "./src/middleware/errorHandler.js";

// Routes
import customerRoutes from "./src/routes/customerRoutes.js";
import meterRoutes from "./src/routes/meterRoutes.js";
import meterWorkspaceRoutes from "./src/routes/meterWorkspaceRoutes.js";
import billingRoutes from "./src/routes/billingRoutes.js";
import paymentRoutes from "./src/routes/paymentRoutes.js";
import aiRoutes from "./src/routes/aiRoutes.js";
import meterChangeRequestRoutes from "./src/routes/meterChangeRequestRoutes.js";
import authRoutes from "./src/routes/authRoutes.js";
import residentRoutes from "./src/routes/residentRoutes.js";

// Initialize Express
const app = express();
const PORT = process.env.PORT || 5001;

// CORS Configuration
const allowedOrigins = (
    process.env.CORS_ORIGIN || "http://localhost:5173"
)
    .split(",")
    .map(origin => origin.trim());

// Global Middleware
app.use(cors({
    origin: allowedOrigins
}));

app.use(express.json());

// Health Check
app.get("/api/health", async (req, res) => {
    try {
        await testConnection();

        res.json({
            status: "ok",
            database: "connected"
        });

    } catch (err) {
        console.error("Health Check Error:", err);

        res.status(500).json({
            status: "error",
            database: "disconnected",
            message: err.message
        });
    }
});

// ========================================
// API ROUTES
// ========================================

// Authentication
app.use("/api/auth", authRoutes);

// Resident API
// เฉพาะผู้ใช้ที่ Login และมี Role = Resident เท่านั้น
app.use(
    "/api/resident",
    requireAuth,
    requireRole("Resident"),
    residentRoutes
);

// Customer Management
app.use("/api/customers", customerRoutes);

// Meter Reading
app.use("/api/meter-readings", meterRoutes);

// Meter Workspace
app.use("/api/meter-workspace", meterWorkspaceRoutes);

// Billing Management
app.use("/api/billing", billingRoutes);

// Payment Management
app.use("/api/payments", paymentRoutes);

// AI / OCR
app.use("/api/ai", aiRoutes);

// Meter Change Requests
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
