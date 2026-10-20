// server.js — Express entry point

import express from "express";
import cors from "cors";
import dotenv from "dotenv";

import { testConnection } from "./src/config/db.js";

// Routes
import customerRoutes from "./src/routes/customerRoutes.js";
import meterRoutes from "./src/routes/meterRoutes.js";
import meterWorkspaceRoutes from "./src/routes/meterWorkspaceRoutes.js";
import billingRoutes from "./src/routes/billingRoutes.js";
import paymentRoutes from "./src/routes/paymentRoutes.js";
import aiRoutes from "./src/routes/aiRoutes.js";
import authRoutes from "./src/routes/authRoutes.js";
import verificationRoutes from "./src/routes/verificationRoutes.js";

// Middleware
import {
    errorHandler,
    notFoundHandler
} from "./src/middleware/errorHandler.js";

dotenv.config();

const app = express();

const PORT =
    process.env.PORT || 5000;

const allowedOrigins =
    (process.env.CORS_ORIGIN || "http://localhost:5173")
        .split(",")
        .map(origin => origin.trim());

// =====================================
// Middleware
// =====================================

app.use(cors({

    origin: allowedOrigins

}));

app.use(express.json());

// =====================================
// Health Check
// =====================================

app.get("/api/health", async (req, res) => {

    try {

        await testConnection();

        res.json({

            status: "ok",

            database: "connected"

        });

    }

    catch (err) {

        res.status(500).json({

            status: "error",

            database: "disconnected",

            message: err.message

        });

    }

});

// =====================================
// API Routes
// =====================================
app.use("/api/auth", authRoutes);

app.use("/api/customers", customerRoutes);

app.use("/api/meter-readings", meterRoutes);

app.use("/api/meter-workspace", meterWorkspaceRoutes);

app.use("/api/billing", billingRoutes);

app.use("/api/payments", paymentRoutes);

app.use("/api/ai", aiRoutes);

app.use("/api/verifications", verificationRoutes);


// =====================================
// Error Handler
// =====================================

app.use(notFoundHandler);

app.use(errorHandler);

// =====================================
// Start Server
// =====================================

app.listen(PORT, async () => {

    console.log(
        `✅ Village Water Billing API running at http://localhost:${PORT}`
    );

    try {

        await testConnection();

        console.log(
            "✅ Connected to TiDB Cloud successfully."
        );

    }

    catch (err) {

        console.error(
            "❌ Could not connect to TiDB Cloud:",
            err.message
        );

    }

});