// src/controllers/authController.js

import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { randomUUID } from "crypto";
import { pool } from "../config/db.js";

// ==========================================
// ตรวจสอบ LINE ID Token กับ LINE Server
// ==========================================

async function verifyLineIdToken(idToken) {
    if (!process.env.LINE_CHANNEL_ID) {
        throw new Error("LINE_CHANNEL_ID is not configured");
    }

    if (!idToken || typeof idToken !== "string") {
        console.warn("[LINE VERIFY] Missing ID Token");
        return null;
    }

    const response = await fetch(
        "https://api.line.me/oauth2/v2.1/verify",
        {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded"
            },
            body: new URLSearchParams({
                id_token: idToken,
                client_id: process.env.LINE_CHANNEL_ID
            })
        }
    );

    const responseText = await response.text();

    let data;

    try {
        data = JSON.parse(responseText);
    } catch {
        console.error("[LINE VERIFY] Invalid JSON response", {
            status: response.status
        });
        return null;
    }

    console.info("[LINE TOKEN AUD DEBUG]", {
        httpStatus: response.status,
        channelIdConfigured: Boolean(process.env.LINE_CHANNEL_ID),
        aud: data.aud || null,
        audMatches: data.aud === process.env.LINE_CHANNEL_ID,
        issuerMatches: data.iss === "https://access.line.me",
        hasSub: Boolean(data.sub),
        subLength: data.sub?.length || 0,
        error: data.error || null,
        errorDescription: data.error_description || null
    });

    if (!response.ok) {
        return null;
    }

    if (
        !data.sub ||
        data.aud !== process.env.LINE_CHANNEL_ID ||
        data.iss !== "https://access.line.me"
    ) {
        return null;
    }

    return {
        LineUserID: data.sub
    };
}

// ==========================================
// สมัครสมาชิกผ่าน LINE Login
// POST /api/auth/register
// ==========================================
export async function register(req, res) {
    try {
        const {
            CustomerCode,
            HouseNo,
            Phone,
            Username,
            Password,
            lineIdToken
        } = req.body;

        if (
            !CustomerCode ||
            !Phone ||
            !Username ||
            !Password ||
            !lineIdToken
        ) {
            return res.status(400).json({
                message: "กรุณากรอกข้อมูลให้ครบถ้วนและเข้าสู่ระบบผ่าน LINE"
            });
        }

        if (String(Password).length < 8) {
            return res.status(400).json({
                message: "รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร"
            });
        }

        const customerCode = String(CustomerCode).trim();
        const houseNo = HouseNo
            ? String(HouseNo).trim()
            : null;
        const phone = String(Phone).trim();
        const username = String(Username).trim();

        if (
            customerCode.length > 20 ||
            (houseNo && houseNo.length > 20) ||
            phone.length > 20 ||
            username.length > 50
        ) {
            return res.status(400).json({
                message: "ข้อมูลบางช่องยาวเกินกำหนด"
            });
        }

        // ตรวจสอบ LINE ID Token
        const lineIdentity = await verifyLineIdToken(lineIdToken);

        if (!lineIdentity) {
            return res.status(401).json({
                message: "การยืนยันตัวตนผ่าน LINE ไม่สำเร็จ กรุณาเข้าสู่ระบบใหม่"
            });
        }

        const lineUserID = lineIdentity.LineUserID;

        console.info("[LINE REGISTER DEBUG]", {
            lineUserIdLength: lineUserID.length,
            lineUserIdPrefix: lineUserID.slice(0, 5),
            lineUserIdSuffix: lineUserID.slice(-4)
        });

        // ค้นหาลูกบ้าน
        const [customers] = await pool.execute(
            `SELECT CustomerID, CustomerName, CustomerCode, Status
             FROM customers
             WHERE CustomerCode = ?
             LIMIT 1`,
            [customerCode]
        );

        if (
            customers.length === 0 ||
            customers[0].Status !== "Active"
        ) {
            return res.status(400).json({
                message: "ไม่พบรหัสลูกบ้าน หรือบัญชีลูกบ้านไม่พร้อมใช้งาน"
            });
        }

        const customer = customers[0];

        // ตรวจสอบว่ามีบัญชีแล้วหรือไม่
        const [existingUsers] = await pool.execute(
            `SELECT UserID
             FROM users
             WHERE CustomerID = ?
             LIMIT 1`,
            [customer.CustomerID]
        );

        if (existingUsers.length > 0) {
            return res.status(409).json({
                message: "ลูกบ้านรายนี้มีบัญชีอยู่แล้ว"
            });
        }

        // ตรวจสอบคำขอสมัครซ้ำ
        const [existingRequests] = await pool.execute(
            `SELECT RequestID
             FROM registration_requests
             WHERE CustomerID = ?
               AND Status IN ('Pending', 'Approved')
             LIMIT 1`,
            [customer.CustomerID]
        );

        if (existingRequests.length > 0) {
            return res.status(409).json({
                message: "มีคำขอสมัครสมาชิกที่กำลังดำเนินการอยู่แล้ว"
            });
        }

        // ตรวจสอบ LINE ซ้ำใน Users
        const [existingLineUsers] = await pool.execute(
            `SELECT UserID
             FROM users
             WHERE LineUserID = ?
             LIMIT 1`,
            [lineUserID]
        );

        if (existingLineUsers.length > 0) {
            return res.status(409).json({
                message: "LINE Account นี้ผูกกับบัญชีผู้ใช้อื่นแล้ว"
            });
        }

        // ตรวจสอบ LINE ซ้ำในคำขอ
        const [existingLineRequests] = await pool.execute(
            `SELECT RequestID
             FROM registration_requests
             WHERE LineUserID = ?
               AND Status IN ('Pending', 'Approved')
             LIMIT 1`,
            [lineUserID]
        );

        if (existingLineRequests.length > 0) {
            return res.status(409).json({
                message: "LINE Account นี้มีคำขอสมัครสมาชิกอยู่แล้ว"
            });
        }

        // ตรวจสอบ Username ซ้ำ
        const [existingUsername] = await pool.execute(
            `SELECT UserID
             FROM users
             WHERE Username = ?
             LIMIT 1`,
            [username]
        );

        if (existingUsername.length > 0) {
            return res.status(409).json({
                message: "ชื่อผู้ใช้นี้ถูกใช้งานแล้ว"
            });
        }

        const [existingRequestUsername] = await pool.execute(
            `SELECT RequestID
             FROM registration_requests
             WHERE Username = ?
               AND Status IN ('Pending', 'Approved')
             LIMIT 1`,
            [username]
        );

        if (existingRequestUsername.length > 0) {
            return res.status(409).json({
                message: "ชื่อผู้ใช้นี้มีคำขอสมัครอยู่แล้ว"
            });
        }

        // เข้ารหัสรหัสผ่าน
        const passwordHash = await bcrypt.hash(
            String(Password),
            12
        );

        // บันทึกคำขอสมัคร
        const [result] = await pool.execute(
            `INSERT INTO registration_requests
                (
                    CustomerID,
                    HouseNo,
                    Phone,
                    Username,
                    PasswordHash,
                    LineUserID,
                    Status
                )
             VALUES (?, ?, ?, ?, ?, ?, 'Pending')`,
            [
                customer.CustomerID,
                houseNo,
                phone,
                username,
                passwordHash,
                lineUserID
            ]
        );

        return res.status(201).json({
            message: "ส่งคำขอสมัครสมาชิกแล้ว กรุณารอเจ้าหน้าที่ตรวจสอบ",
            RequestID: result.insertId,
            status: "Pending"
        });

    } catch (error) {
        console.error("Registration error:", error);

        if (error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({
                message: "ข้อมูลสมัครสมาชิกซ้ำ กรุณาตรวจสอบอีกครั้ง"
            });
        }

        return res.status(500).json({
            message: "เกิดข้อผิดพลาดในการสมัครสมาชิก"
        });
    }
}

// ==========================================
// เข้าสู่ระบบ Username / Password
// POST /api/auth/login
// สร้าง Session แยกใหม่ทุกครั้งที่เข้าสู่ระบบ
// ==========================================
export async function login(req, res) {
    try {
        const { Username, Password } = req.body;

        if (!Username || !Password) {
            return res.status(400).json({
                message: "กรุณากรอกชื่อผู้ใช้และรหัสผ่าน"
            });
        }

        if (!process.env.JWT_SECRET) {
            console.error("JWT_SECRET is not configured");

            return res.status(500).json({
                message: "ระบบยืนยันตัวตนยังไม่ได้ตั้งค่า"
            });
        }

        const [users] = await pool.execute(
            `SELECT
                UserID,
                CustomerID,
                Username,
                PasswordHash,
                Role,
                Status
             FROM users
             WHERE Username = ?
             LIMIT 1`,
            [String(Username).trim()]
        );

        if (
            users.length === 0 ||
            users[0].Status !== "Active"
        ) {
            return res.status(401).json({
                message: "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง"
            });
        }

        const user = users[0];

        const passwordMatches = await bcrypt.compare(
            String(Password),
            user.PasswordHash
        );

        if (!passwordMatches) {
            return res.status(401).json({
                message: "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง"
            });
        }

        // สร้าง Session ID ใหม่ทุกครั้งที่ Login
        // รองรับการ Login หลายอุปกรณ์พร้อมกัน
        const sessionId = randomUUID();

        // บันทึกข้อมูลอุปกรณ์จาก User-Agent
        const deviceInfo = String(
            req.headers["user-agent"] || "Unknown device"
        ).slice(0, 255);

        // บันทึก Session ลงฐานข้อมูล
        // กำหนด Idle Timeout เริ่มต้น 15 นาที
        await pool.execute(
            `INSERT INTO user_sessions
                (
                    SessionID,
                    UserID,
                    DeviceInfo,
                    LastActivityAt,
                    ExpiresAt
                )
             VALUES (
                ?,
                ?,
                ?,
                CURRENT_TIMESTAMP,
                DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 15 MINUTE)
             )`,
            [
                sessionId,
                user.UserID,
                deviceInfo
            ]
        );

        // เพิ่ม Session ID ลงใน JWT
        const token = jwt.sign(
            {
                sub: String(user.UserID),
                role: user.Role,
                sid: sessionId
            },
            process.env.JWT_SECRET,
            {
                expiresIn: "2h",
                issuer: "smart-village",
                algorithm: "HS256"
            }
        );

        return res.json({
            message: "เข้าสู่ระบบสำเร็จ",
            token,
            session: {
                SessionID: sessionId,
                IdleTimeoutMinutes: 15
            },
            user: {
                UserID: user.UserID,
                CustomerID: user.CustomerID,
                Username: user.Username,
                Role: user.Role
            }
        });

    } catch (error) {
        console.error("Login error:", error);

        return res.status(500).json({
            message: "เกิดข้อผิดพลาดในการเข้าสู่ระบบ"
        });
    }
}


// ==========================================
// เข้าสู่ระบบด้วย LINE
// POST /api/auth/line-login
// ==========================================
export async function lineLogin(req, res) {
    try {
        console.info("[LINE LOGIN] Starting LINE Login");

        const { lineIdToken } = req.body;

        // 1. ตรวจสอบ ID Token
        if (
            !lineIdToken ||
            typeof lineIdToken !== "string"
        ) {
            console.warn("[LINE LOGIN] Missing ID Token");

            return res.status(400).json({
                message: "ไม่พบข้อมูลยืนยันตัวตนจาก LINE"
            });
        }

        // 2. ตรวจสอบ JWT Secret
        if (!process.env.JWT_SECRET) {
            console.error("[LINE LOGIN] JWT_SECRET is not configured");

            return res.status(500).json({
                message: "ระบบยืนยันตัวตนยังไม่ได้ตั้งค่า"
            });
        }

        // 3. ตรวจสอบ LINE Channel ID
        if (!process.env.LINE_CHANNEL_ID) {
            console.error("[LINE LOGIN] LINE_CHANNEL_ID is not configured");

            return res.status(500).json({
                message: "ระบบ LINE Login ยังไม่ได้ตั้งค่า"
            });
        }

        // 4. ตรวจสอบ ID Token กับ LINE Server
        const lineIdentity = await verifyLineIdToken(lineIdToken);

        if (
            !lineIdentity ||
            !lineIdentity.LineUserID
        ) {
            console.warn("[LINE LOGIN] LINE identity verification failed");

            return res.status(401).json({
                message: "การยืนยันตัวตนผ่าน LINE ไม่สำเร็จ กรุณาลองใหม่"
            });
        }

        const lineUserId = lineIdentity.LineUserID;

        console.info("[LINE LOGIN DEBUG]", {
            lineUserIdLength: lineUserId.length,
            lineUserIdPrefix: lineUserId.slice(0, 5),
            lineUserIdSuffix: lineUserId.slice(-4)
        });

        // 5. ตรวจสอบข้อมูล LINE User ID
        // ไม่บันทึก ID Token หรือ JWT ลง Logs
        const maskedLineUserId =
            lineUserId.length > 10
                ? `${lineUserId.slice(0, 5)}...${lineUserId.slice(-4)}`
                : "********";

        console.info("[LINE VERIFY DEBUG]", {
            channelIdConfigured: Boolean(process.env.LINE_CHANNEL_ID),
            lineUserIdLength: lineUserId.length,
            issuerValid: true
        });

        // 6. เปรียบเทียบกับบัญชีทดสอบ testLINE
        // ใช้เพื่อตรวจสอบชั่วคราวเท่านั้น
        const testLineUserId =
            "U073e0aa616556b3c632294738460a5c6";

        const matchesTestAccount =
            lineUserId === testLineUserId;

        console.info("[LINE LOGIN DEBUG]", {
            LineUserID: maskedLineUserId,
            lineUserIdLength: lineUserId.length,
            matchesTestAccount
        });

        // 7. ค้นหาบัญชีลูกบ้านที่ผูกกับ LINE
        const [users] = await pool.execute(
            `SELECT
                UserID,
                CustomerID,
                Username,
                Role,
                Status
             FROM users
             WHERE LineUserID = ?
               AND Role = 'Resident'
             LIMIT 1`,
            [lineUserId]
        );

        console.info("[LINE LOGIN] User lookup result", {
            found: users.length > 0,
            userCount: users.length
        });

        // 8. ไม่พบบัญชีที่เชื่อมกับ LINE
        if (users.length === 0) {
            console.warn("[LINE LOGIN] No linked resident account found", {
                LineUserID: maskedLineUserId,
                matchesTestAccount
            });

            return res.status(404).json({
                message: "ไม่พบบัญชีลูกบ้านที่เชื่อมต่อกับ LINE นี้ กรุณาตรวจสอบบัญชีหรือติดต่อเจ้าหน้าที่"
            });
        }

        const user = users[0];

        console.info("[LINE LOGIN] Resident account found", {
            UserID: user.UserID,
            CustomerID: user.CustomerID,
            Username: user.Username,
            Role: user.Role,
            Status: user.Status
        });

        // 9. ตรวจสอบสถานะบัญชี
        if (user.Status !== "Active") {
            console.warn("[LINE LOGIN] Account is inactive", {
                UserID: user.UserID,
                Status: user.Status
            });

            return res.status(403).json({
                message: "บัญชีของคุณยังไม่พร้อมใช้งาน กรุณาติดต่อผู้ดูแลระบบ"
            });
        }

        // 10. สร้าง Session ID ใหม่
        const sessionId = randomUUID();

        const deviceInfo = String(
            req.headers["user-agent"] || "Unknown device"
        ).slice(0, 255);

        // 11. บันทึก Session ลงฐานข้อมูล
        console.info("[LINE LOGIN] Creating user session", {
            UserID: user.UserID
        });

        await pool.execute(
            `INSERT INTO user_sessions
                (
                    SessionID,
                    UserID,
                    DeviceInfo,
                    LastActivityAt,
                    ExpiresAt
                )
             VALUES (
                ?,
                ?,
                ?,
                CURRENT_TIMESTAMP,
                DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 15 MINUTE)
             )`,
            [
                sessionId,
                user.UserID,
                deviceInfo
            ]
        );

        console.info("[LINE LOGIN] Session created successfully", {
            UserID: user.UserID
        });

        // 12. สร้าง JWT ด้วยรูปแบบเดียวกับ Username / Password
        const token = jwt.sign(
            {
                sub: String(user.UserID),
                role: user.Role,
                sid: sessionId
            },
            process.env.JWT_SECRET,
            {
                expiresIn: "2h",
                issuer: "smart-village",
                algorithm: "HS256"
            }
        );

        console.info("[LINE LOGIN] JWT created successfully", {
            UserID: user.UserID,
            CustomerID: user.CustomerID,
            Role: user.Role
        });

        // 13. ส่งผลการเข้าสู่ระบบกลับ Frontend
        return res.status(200).json({
            message: "เข้าสู่ระบบด้วย LINE สำเร็จ",
            token,
            session: {
                SessionID: sessionId,
                IdleTimeoutMinutes: 15
            },
            user: {
                UserID: user.UserID,
                CustomerID: user.CustomerID,
                Username: user.Username,
                Role: user.Role
            }
        });

    } catch (error) {
        console.error("[LINE LOGIN] Login error:", {
            name: error.name,
            message: error.message,
            code: error.code,
            status: error.status
        });

        return res.status(500).json({
            message: "เกิดข้อผิดพลาดในการเข้าสู่ระบบด้วย LINE"
        });
    }
}


// ==========================================
// ตรวจสอบสถานะ Session
// GET /api/auth/session
// ==========================================
export async function getSession(req, res) {
    try {
        const sessionId = req.user?.SessionID;
        const userId = req.user?.UserID;

        if (!sessionId || !userId) {
            return res.status(401).json({
                message: "ไม่พบข้อมูล Session",
                code: "SESSION_INVALID"
            });
        }

        const [sessions] = await pool.execute(
            `SELECT
                SessionID,
                LastActivityAt,
                ExpiresAt,
                GREATEST(
                    0,
                    TIMESTAMPDIFF(
                        SECOND,
                        CURRENT_TIMESTAMP,
                        ExpiresAt
                    )
                ) AS RemainingSeconds
             FROM user_sessions
             WHERE SessionID = ?
               AND UserID = ?
               AND RevokedAt IS NULL
               AND ExpiresAt > CURRENT_TIMESTAMP
             LIMIT 1`,
            [sessionId, userId]
        );

        if (sessions.length === 0) {
            return res.status(401).json({
                message: "Session หมดอายุหรือถูกยกเลิกแล้ว กรุณาเข้าสู่ระบบใหม่",
                code: "SESSION_EXPIRED"
            });
        }

        return res.json({
            active: true,
            session: sessions[0]
        });

    } catch (error) {
        console.error("Get session error:", error);

        return res.status(500).json({
            message: "ไม่สามารถตรวจสอบ Session ได้"
        });
    }
}

// ==========================================
// ต่ออายุ Session อีก 15 นาที
// POST /api/auth/session/extend
// ต่อได้เฉพาะ Session ที่ยังไม่หมดอายุ
// ==========================================
export async function extendSession(req, res) {
    try {
        const sessionId = req.user?.SessionID;
        const userId = req.user?.UserID;

        if (!sessionId || !userId) {
            return res.status(401).json({
                message: "ไม่พบข้อมูล Session",
                code: "SESSION_INVALID"
            });
        }

        const [result] = await pool.execute(
            `UPDATE user_sessions
             SET
                LastActivityAt = CURRENT_TIMESTAMP,
                ExpiresAt = DATE_ADD(
                    CURRENT_TIMESTAMP,
                    INTERVAL 15 MINUTE
                )
             WHERE SessionID = ?
               AND UserID = ?
               AND RevokedAt IS NULL
               AND ExpiresAt > CURRENT_TIMESTAMP`,
            [sessionId, userId]
        );

        if (result.affectedRows !== 1) {
            return res.status(401).json({
                message: "Session หมดอายุแล้ว กรุณาเข้าสู่ระบบใหม่",
                code: "SESSION_EXPIRED"
            });
        }

        const [sessions] = await pool.execute(
            `SELECT
                SessionID,
                LastActivityAt,
                ExpiresAt,
                GREATEST(
                    0,
                    TIMESTAMPDIFF(
                        SECOND,
                        CURRENT_TIMESTAMP,
                        ExpiresAt
                    )
                ) AS RemainingSeconds
             FROM user_sessions
             WHERE SessionID = ?
               AND UserID = ?
               AND RevokedAt IS NULL
             LIMIT 1`,
            [sessionId, userId]
        );

        if (sessions.length === 0) {
            return res.status(401).json({
                message: "ไม่พบ Session กรุณาเข้าสู่ระบบใหม่",
                code: "SESSION_INVALID"
            });
        }

        return res.json({
            message: "ต่ออายุ Session สำเร็จ",
            active: true,
            session: sessions[0]
        });

    } catch (error) {
        console.error("Extend session error:", error);

        return res.status(500).json({
            message: "ไม่สามารถต่ออายุ Session ได้"
        });
    }
}

// ==========================================
// Logout เฉพาะอุปกรณ์ปัจจุบัน
// POST /api/auth/logout
// ==========================================
export async function logout(req, res) {
    try {
        const sessionId = req.user?.SessionID;
        const userId = req.user?.UserID;

        if (!sessionId || !userId) {
            return res.status(401).json({
                message: "ไม่พบข้อมูล Session",
                code: "SESSION_INVALID"
            });
        }

        const [result] = await pool.execute(
            `UPDATE user_sessions
             SET RevokedAt = CURRENT_TIMESTAMP
             WHERE SessionID = ?
               AND UserID = ?
               AND RevokedAt IS NULL`,
            [sessionId, userId]
        );

        return res.json({
            success: true,
            message: "ออกจากระบบสำเร็จ",
            revoked: result.affectedRows > 0
        });

    } catch (error) {
        console.error("Logout error:", error);

        return res.status(500).json({
            message: "ไม่สามารถออกจากระบบได้"
        });
    }
}

// ==========================================
// รายการคำขอสมัครสมาชิกที่รออนุมัติ
// GET /api/auth/admin/registration-requests
// ==========================================
export async function getPendingRequests(req, res) {
    try {
        const [requests] = await pool.execute(
            `SELECT
                r.RequestID,
                r.CustomerID,
                c.CustomerCode,
                c.CustomerName,
                r.HouseNo,
                r.Phone,
                r.Username,
                r.Status,
                r.CreatedAt
             FROM registration_requests r
             INNER JOIN customers c
                ON c.CustomerID = r.CustomerID
             WHERE r.Status = 'Pending'
             ORDER BY r.CreatedAt ASC`
        );

        return res.json({
            count: requests.length,
            requests
        });

    } catch (error) {
        console.error("Get pending requests error:", error);

        return res.status(500).json({
            message: "ไม่สามารถโหลดคำขอสมัครสมาชิกได้"
        });
    }
}

// ==========================================
// อนุมัติ / ปฏิเสธคำขอสมัครสมาชิก
// เมื่ออนุมัติจะสร้างบัญชี Resident ทันที
// PATCH /api/auth/admin/registration-requests/:requestId/review
// ==========================================
export async function reviewRegistrationRequest(req, res) {
    let connection;

    try {
        const requestId = Number(req.params.requestId);
        const { decision, remark } = req.body;

        if (
            !Number.isSafeInteger(requestId) ||
            requestId <= 0
        ) {
            return res.status(400).json({
                message: "RequestID ไม่ถูกต้อง"
            });
        }

        if (!["Approved", "Rejected"].includes(decision)) {
            return res.status(400).json({
                message: "decision ต้องเป็น Approved หรือ Rejected"
            });
        }

        if (
            remark !== undefined &&
            (
                typeof remark !== "string" ||
                remark.length > 255
            )
        ) {
            return res.status(400).json({
                message: "หมายเหตุต้องเป็นข้อความไม่เกิน 255 ตัวอักษร"
            });
        }

        if (!req.user?.UserID) {
            return res.status(401).json({
                message: "ไม่พบข้อมูลผู้ดูแลระบบ กรุณาเข้าสู่ระบบใหม่"
            });
        }

        connection = await pool.getConnection();
        await connection.beginTransaction();

        // ล็อกคำขอเพื่อป้องกันการอนุมัติซ้ำ
        const [requests] = await connection.execute(
            `SELECT
                r.RequestID,
                r.CustomerID,
                r.Phone,
                r.HouseNo,
                r.Username,
                r.PasswordHash,
                r.LineUserID,
                r.Status,
                c.Status AS CustomerStatus
             FROM registration_requests r
             INNER JOIN customers c
                ON c.CustomerID = r.CustomerID
             WHERE r.RequestID = ?
             LIMIT 1
             FOR UPDATE`,
            [requestId]
        );

        if (requests.length === 0) {
            await connection.rollback();

            return res.status(404).json({
                message: "ไม่พบคำขอสมัครสมาชิก"
            });
        }

        const request = requests[0];

        if (request.Status !== "Pending") {
            await connection.rollback();

            return res.status(409).json({
                message: request.Status === "Completed"
                    ? "คำขอนี้ได้รับอนุมัติและสร้างบัญชีแล้ว"
                    : "คำขอนี้ได้รับการตรวจสอบไปแล้ว"
            });
        }

        const reviewRemark = remark?.trim() || null;

        // ======================================
        // กรณีปฏิเสธ
        // ======================================
        if (decision === "Rejected") {
            const [result] = await connection.execute(
                `UPDATE registration_requests
                 SET Status = 'Rejected',
                     ReviewedBy = ?,
                     ReviewedAt = CURRENT_TIMESTAMP,
                     ReviewRemark = ?,
                     UpdatedAt = CURRENT_TIMESTAMP
                 WHERE RequestID = ?
                   AND Status = 'Pending'`,
                [
                    req.user.UserID,
                    reviewRemark,
                    requestId
                ]
            );

            if (result.affectedRows !== 1) {
                throw new Error("ไม่สามารถปฏิเสธคำขอได้");
            }

            await connection.commit();

            return res.json({
                message: "ปฏิเสธคำขอสมัครสมาชิกแล้ว",
                RequestID: requestId,
                status: "Rejected",
                accountCreated: false
            });
        }

        // ======================================
        // กรณีอนุมัติ
        // ======================================

        // ตรวจสอบสถานะลูกบ้าน
        if (request.CustomerStatus !== "Active") {
            await connection.rollback();

            return res.status(403).json({
                message: "บัญชีลูกบ้านนี้ไม่สามารถสมัครสมาชิกได้ เนื่องจากไม่ได้อยู่ในสถานะ Active"
            });
        }

        // ตรวจสอบข้อมูลที่จำเป็นก่อนสร้างบัญชี
        if (
            !request.Username ||
            !request.PasswordHash ||
            !request.LineUserID
        ) {
            await connection.rollback();

            return res.status(400).json({
                message: "ข้อมูลสมัครสมาชิกไม่ครบถ้วน ไม่สามารถสร้างบัญชีได้"
            });
        }

        // ตรวจสอบบัญชีซ้ำทั้ง CustomerID, Username และ LineUserID
        const [existingUsers] = await connection.execute(
            `SELECT
                UserID,
                CustomerID,
                Username,
                LineUserID
             FROM users
             WHERE CustomerID = ?
                OR Username = ?
                OR LineUserID = ?
             LIMIT 1
             FOR UPDATE`,
            [
                request.CustomerID,
                request.Username,
                request.LineUserID
            ]
        );

        if (existingUsers.length > 0) {
            await connection.rollback();

            return res.status(409).json({
                message: "พบข้อมูลลูกบ้าน ชื่อผู้ใช้ หรือ LINE นี้ถูกใช้งานแล้ว ไม่สามารถสร้างบัญชีซ้ำได้"
            });
        }

        // สร้างบัญชี Resident
        // ใช้ PasswordHash และ LineUserID จากคำขอที่ผ่าน LINE Login
        const [userResult] = await connection.execute(
            `INSERT INTO users
                (
                    CustomerID,
                    Username,
                    PasswordHash,
                    LineUserID,
                    Role,
                    Status
                )
             VALUES (?, ?, ?, ?, 'Resident', 'Active')`,
            [
                request.CustomerID,
                request.Username,
                request.PasswordHash,
                request.LineUserID
            ]
        );

        // อัปเดตเบอร์โทรศัพท์ลูกบ้าน
        await connection.execute(
            `UPDATE customers
             SET Phone = ?,
                 UpdatedAt = CURRENT_TIMESTAMP
             WHERE CustomerID = ?`,
            [
                request.Phone,
                request.CustomerID
            ]
        );

        // เปลี่ยนสถานะเป็น Completed หลังสร้างบัญชีสำเร็จ
        const [updateResult] = await connection.execute(
            `UPDATE registration_requests
             SET Status = 'Completed',
                 ReviewedBy = ?,
                 ReviewedAt = CURRENT_TIMESTAMP,
                 ReviewRemark = ?,
                 UpdatedAt = CURRENT_TIMESTAMP
             WHERE RequestID = ?
               AND Status = 'Pending'`,
            [
                req.user.UserID,
                reviewRemark,
                requestId
            ]
        );

        if (updateResult.affectedRows !== 1) {
            throw new Error("ไม่สามารถเปลี่ยนสถานะคำขอเป็น Completed ได้");
        }

        // ยืนยัน Transaction
        await connection.commit();

        return res.status(200).json({
            message: "อนุมัติคำขอและสร้างบัญชีลูกบ้านสำเร็จ",
            RequestID: requestId,
            UserID: userResult.insertId,
            Username: request.Username,
            Role: "Resident",
            status: "Completed",
            accountCreated: true
        });

    } catch (error) {
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                console.error("Registration review rollback error:", rollbackError);
            }
        }

        console.error("Review registration request error:", error);

        if (error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({
                message: "ข้อมูลบัญชีซ้ำ กรุณาตรวจสอบ CustomerID, Username หรือ LINE Account"
            });
        }

        return res.status(500).json({
            message: "ไม่สามารถตรวจสอบคำขอสมัครสมาชิกได้"
        });

    } finally {
        if (connection) {
            connection.release();
        }
    }
}

// ==========================================
// ดูรายละเอียดคำขอสมัครสมาชิก
// GET /api/auth/admin/registration-requests/:requestId
// ==========================================
export async function getRegistrationRequestById(req, res) {
    try {
        const requestId = Number(req.params.requestId);

        if (
            !Number.isSafeInteger(requestId) ||
            requestId <= 0
        ) {
            return res.status(400).json({
                message: "RequestID ไม่ถูกต้อง"
            });
        }

        const [requests] = await pool.execute(
            `SELECT
                r.RequestID,
                r.CustomerID,
                c.CustomerCode,
                c.CustomerName,
                r.HouseNo,
                r.Phone,
                r.Username,
                r.Status,
                r.ReviewedBy,
                r.ReviewedAt,
                r.ReviewRemark,
                r.CreatedAt,
                r.UpdatedAt
             FROM registration_requests r
             INNER JOIN customers c
                ON c.CustomerID = r.CustomerID
             WHERE r.RequestID = ?
             LIMIT 1`,
            [requestId]
        );

        if (requests.length === 0) {
            return res.status(404).json({
                message: "ไม่พบคำขอสมัครสมาชิก"
            });
        }

        return res.json({
            request: requests[0]
        });

    } catch (error) {
        console.error("Get registration request error:", error);

        return res.status(500).json({
            message: "ไม่สามารถโหลดรายละเอียดคำขอได้"
        });
    }
}

// ==========================================
// API เดิมสำหรับ Complete Registration
// ไม่ใช้แล้ว เนื่องจากสร้างบัญชีตอน Admin อนุมัติ
// เก็บ export ไว้เพื่อไม่ให้ authRoutes.js import error
// ==========================================
export async function completeRegistration(req, res) {
    return res.status(410).json({
        message: "ขั้นตอนนี้ถูกยกเลิกแล้ว ระบบจะสร้างบัญชีให้อัตโนมัติเมื่อ Admin อนุมัติคำขอ"
    });
}