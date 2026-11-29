
import jwt from "jsonwebtoken";
import { pool } from "../config/db.js";

// ==========================================
// ตรวจสอบ JWT, Session และสถานะบัญชีผู้ใช้
// ==========================================
export async function requireAuth(req, res, next) {
    try {
        // 1. ตรวจสอบ Authorization Header
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({
                message: "กรุณาเข้าสู่ระบบก่อนใช้งาน",
                code: "AUTH_REQUIRED"
            });
        }

        // 2. แยก Token ออกจาก Header
        const token = authHeader.slice(7).trim();

        if (!token) {
            return res.status(401).json({
                message: "ไม่พบ Token กรุณาเข้าสู่ระบบใหม่",
                code: "TOKEN_MISSING"
            });
        }

        // 3. ตรวจสอบ JWT_SECRET
        if (!process.env.JWT_SECRET) {
            console.error("JWT_SECRET is not configured");

            return res.status(500).json({
                message: "ระบบยืนยันตัวตนยังไม่ได้ตั้งค่า"
            });
        }

        // 4. ตรวจสอบความถูกต้องของ JWT
        const payload = jwt.verify(
            token,
            process.env.JWT_SECRET,
            {
                algorithms: ["HS256"],
                issuer: "smart-village"
            }
        );

        // 5. ตรวจสอบข้อมูล UserID และ SessionID ใน Token
        if (
            !payload ||
            typeof payload.sub !== "string" ||
            payload.sub.trim() === "" ||
            typeof payload.sid !== "string" ||
            payload.sid.trim() === ""
        ) {
            return res.status(401).json({
                message: "ข้อมูล Session ไม่ถูกต้อง กรุณาเข้าสู่ระบบใหม่",
                code: "SESSION_INVALID"
            });
        }

        // 6. ตรวจสอบ Session จากฐานข้อมูล
        // ต้องเป็น Session ของ UserID เดียวกับใน JWT
        // ต้องไม่ถูกยกเลิก และต้องยังไม่หมดอายุ
        const [sessions] = await pool.execute(
            `SELECT
                SessionID,
                UserID,
                LastActivityAt,
                ExpiresAt,
                RevokedAt
             FROM user_sessions
             WHERE SessionID = ?
               AND UserID = ?
               AND RevokedAt IS NULL
               AND ExpiresAt > CURRENT_TIMESTAMP
             LIMIT 1`,
            [
                payload.sid,
                payload.sub
            ]
        );

        if (sessions.length === 0) {
            return res.status(401).json({
                message: "Session หมดอายุหรือถูกยกเลิกแล้ว กรุณาเข้าสู่ระบบใหม่",
                code: "SESSION_EXPIRED"
            });
        }

        const session = sessions[0];

        // 7. ตรวจสอบบัญชีผู้ใช้จากฐานข้อมูล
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
                message: "ไม่พบบัญชีผู้ใช้ กรุณาเข้าสู่ระบบใหม่",
                code: "USER_NOT_FOUND"
            });
        }

        const user = users[0];

        // 8. ตรวจสอบสถานะบัญชี
        if (user.Status !== "Active") {
            return res.status(401).json({
                message: "บัญชีไม่พร้อมใช้งาน กรุณาติดต่อผู้ดูแลระบบ",
                code: "ACCOUNT_INACTIVE"
            });
        }

        // 9. เก็บข้อมูลผู้ใช้และ Session ไว้ใน Request
        req.user = {
            UserID: user.UserID,
            CustomerID: user.CustomerID,
            Username: user.Username,
            Role: user.Role,
            SessionID: session.SessionID
        };

        req.session = {
            SessionID: session.SessionID,
            LastActivityAt: session.LastActivityAt,
            ExpiresAt: session.ExpiresAt
        };

        // 10. ผ่านการตรวจสอบแล้ว
        return next();

    } catch (error) {
        // JWT หมดอายุหรือไม่ถูกต้อง
        if (
            error.name === "TokenExpiredError" ||
            error.name === "JsonWebTokenError" ||
            error.name === "NotBeforeError"
        ) {
            return res.status(401).json({
                message: "Token ไม่ถูกต้องหรือหมดอายุ กรุณาเข้าสู่ระบบใหม่",
                code: "TOKEN_INVALID"
            });
        }

        // ข้อผิดพลาดจากฐานข้อมูลหรือระบบอื่น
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
    if (!req.user) {
        return res.status(401).json({
            message: "กรุณาเข้าสู่ระบบก่อนใช้งาน"
        });
    }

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
