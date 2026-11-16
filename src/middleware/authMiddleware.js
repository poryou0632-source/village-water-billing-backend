import jwt from "jsonwebtoken";
import { pool } from "../config/db.js";

// ==========================================
// ตรวจสอบ JWT และสถานะบัญชีผู้ใช้
// ==========================================
export async function requireAuth(req, res, next) {
    try {
        // 1. ตรวจสอบ Authorization Header
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({
                message: "กรุณาเข้าสู่ระบบก่อนใช้งาน"
            });
        }

        // 2. แยก Token ออกจาก Header
        const token = authHeader.slice(7).trim();

        if (!token) {
            return res.status(401).json({
                message: "ไม่พบ Token กรุณาเข้าสู่ระบบใหม่"
            });
        }

        // 3. ตรวจสอบการตั้งค่า JWT_SECRET
        if (!process.env.JWT_SECRET) {
            console.error("JWT_SECRET is not configured");

            return res.status(500).json({
                message: "ระบบยืนยันตัวตนยังไม่ได้ตั้งค่า"
            });
        }

        // 4. ตรวจสอบความถูกต้องของ Token
        const payload = jwt.verify(
            token,
            process.env.JWT_SECRET,
            {
                algorithms: ["HS256"],
                issuer: "smart-village"
            }
        );

        // 5. ตรวจสอบข้อมูล UserID ใน Token
        if (
            !payload ||
            typeof payload.sub !== "string" ||
            payload.sub.trim() === ""
        ) {
            return res.status(401).json({
                message: "ข้อมูล Token ไม่ถูกต้อง กรุณาเข้าสู่ระบบใหม่"
            });
        }

        // 6. ตรวจสอบบัญชีผู้ใช้จากฐานข้อมูล
        // เพื่อให้ตรวจพบกรณีบัญชีถูกระงับหรือปิดใช้งาน
        const [users] = await pool.execute(
            `SELECT
                UserID,
                CustomerID,
                Username,
                Role,
                Status
             FROM users
             WHERE UserID = ?
             LIMIT 1`,
            [payload.sub]
        );

        if (users.length === 0) {
            return res.status(401).json({
                message: "ไม่พบบัญชีผู้ใช้ กรุณาเข้าสู่ระบบใหม่"
            });
        }

        const user = users[0];

        if (user.Status !== "Active") {
            return res.status(401).json({
                message: "บัญชีไม่พร้อมใช้งาน กรุณาติดต่อผู้ดูแลระบบ"
            });
        }

        // 7. เก็บข้อมูลผู้ใช้ไว้ใน req.user
        // Controller ถัดไปสามารถใช้ข้อมูลนี้ตรวจสอบสิทธิ์ได้
        req.user = {
            UserID: user.UserID,
            CustomerID: user.CustomerID,
            Username: user.Username,
            Role: user.Role
        };

        // 8. ผ่านการตรวจสอบแล้ว ส่งต่อไปยัง Middleware หรือ Controller
        return next();

    } catch (error) {
        // Token หมดอายุหรือไม่ถูกต้อง
        if (
            error.name === "TokenExpiredError" ||
            error.name === "JsonWebTokenError" ||
            error.name === "NotBeforeError"
        ) {
            return res.status(401).json({
                message: "Token ไม่ถูกต้องหรือหมดอายุ กรุณาเข้าสู่ระบบใหม่"
            });
        }

        // ข้อผิดพลาดอื่น เช่น ฐานข้อมูลเชื่อมต่อไม่ได้
        console.error("Authentication error:", error);

        return res.status(500).json({
            message: "เกิดข้อผิดพลาดในการตรวจสอบสิทธิ์"
        });
    }
}

// ==========================================
// อนุญาตเฉพาะ Admin
// ต้องใช้ requireAuth ก่อนเสมอ
// ==========================================
export function requireAdmin(req, res, next) {
    // ยังไม่มีข้อมูลผู้ใช้ แสดงว่ายังไม่ผ่านการยืนยันตัวตน
    if (!req.user) {
        return res.status(401).json({
            message: "กรุณาเข้าสู่ระบบก่อนใช้งาน"
        });
    }

    // เข้าสู่ระบบแล้ว แต่ไม่ใช่ Admin
    if (req.user.Role !== "Admin") {
        return res.status(403).json({
            message: "คุณไม่มีสิทธิ์ดำเนินการนี้ เฉพาะผู้ดูแลระบบเท่านั้น"
        });
    }

    return next();
}

// ==========================================
// อนุญาตตาม Role ที่กำหนด
// ตัวอย่าง requireRole("MeterReader", "Admin")
// ==========================================
export function requireRole(...allowedRoles) {
    return function (req, res, next) {
        if (!req.user) {
            return res.status(401).json({
                message: "กรุณาเข้าสู่ระบบก่อนใช้งาน"
            });
        }

        if (!allowedRoles.includes(req.user.Role)) {
            return res.status(403).json({
                message: "คุณไม่มีสิทธิ์เข้าถึงข้อมูลส่วนนี้"
            });
        }

        return next();
    };
}