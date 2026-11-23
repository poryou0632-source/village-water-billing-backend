
// src/middleware/errorHandler.js
// Centralized error handler

export function notFoundHandler(req, res) {
    return res.status(404).json({
        success: false,
        message: `Route ${req.method} ${req.originalUrl} not found.`
    });
}

export function errorHandler(err, req, res, next) {
    console.error("[API ERROR]", err);

    // ป้องกันการส่ง response ซ้ำ
    if (res.headersSent) {
        return next(err);
    }

    // ----------------------------------------
    // Multer: File upload errors
    // ----------------------------------------

    if (err.name === "MulterError") {
        if (err.code === "LIMIT_FILE_SIZE") {
            return res.status(400).json({
                success: false,
                message: "ไฟล์มีขนาดใหญ่เกิน 5 MB"
            });
        }

        if (err.code === "LIMIT_FILE_COUNT") {
            return res.status(400).json({
                success: false,
                message: "สามารถอัปโหลดได้ครั้งละ 1 ไฟล์"
            });
        }

        if (err.code === "LIMIT_UNEXPECTED_FILE") {
            return res.status(400).json({
                success: false,
                message: "ชื่อช่องอัปโหลดไฟล์ไม่ถูกต้อง"
            });
        }

        return res.status(400).json({
            success: false,
            message: "ไม่สามารถอัปโหลดไฟล์ได้"
        });
    }

    // ----------------------------------------
    // File type validation from multer fileFilter
    // ----------------------------------------

    if (
        err.message === "รองรับเฉพาะไฟล์ JPG, PNG และ WebP"
    ) {
        return res.status(400).json({
            success: false,
            message: err.message
        });
    }

    // ----------------------------------------
    // Other application errors
    // ----------------------------------------

    const status = Number(err.status || err.statusCode);

    if (
        Number.isInteger(status) &&
        status >= 400 &&
        status <= 599
    ) {
        return res.status(status).json({
            success: false,
            message: status >= 500
                ? "เกิดข้อผิดพลาดภายในระบบ กรุณาลองใหม่อีกครั้ง"
                : err.message || "คำขอไม่ถูกต้อง"
        });
    }

    // ----------------------------------------
    // Unexpected errors
    // ----------------------------------------

    return res.status(500).json({
        success: false,
        message: "เกิดข้อผิดพลาดภายในระบบ กรุณาลองใหม่อีกครั้ง"
    });
}
