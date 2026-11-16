// src/routes/aiRoutes.js

import express from "express";

import { detectMeterReading } from "../controllers/aiController.js";

import { upload } from "../middleware/upload.js";

const router = express.Router();

router.post(

    "/read-meter",

    upload.single("image"),

    detectMeterReading

);

export default router;