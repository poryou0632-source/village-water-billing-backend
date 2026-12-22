// src/controllers/authController.js

import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import {
    randomUUID,
    randomBytes,
    createHash
} from "crypto";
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
// แจ้งเตือน Admin ทุกคนผ่าน LINE OA
// ==========================================

async function notifyAdminsNewRegistration(registration) {
    const accessToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;

    if (!accessToken) {
        console.error(
            "[LINE NOTIFICATION] LINE_CHANNEL_ACCESS_TOKEN is not configured"
        );
        return;
    }

    try {
        // ค้นหา Admin ทุกคนที่ Active และเชื่อม LINE แล้ว
        const [admins] = await pool.execute(
            `SELECT UserID, Username, LineUserID
             FROM users
             WHERE Role = 'Admin'
               AND Status = 'Active'
               AND LineUserID IS NOT NULL
               AND LineUserID <> ''`
        );

        if (admins.length === 0) {
            console.log(
                "[LINE NOTIFICATION] No linked Admin accounts found"
            );
            return;
        }

        const message = {
            type: "text",
            text:
                "🔔 มีคำขอสมัครสมาชิกใหม่\n\n" +
                `รหัสคำขอ: ${registration.RequestID}\n` +
                `รหัสผู้ใช้น้ำ: ${registration.CustomerCode}\n` +
                `บ้านเลขที่: ${registration.HouseNo || "-"}\n` +
                `ชื่อผู้ใช้: ${registration.Username}\n` +
                "สถานะ: รอการอนุมัติ\n\n" +
                "กรุณาเข้าสู่ระบบเว็บไซต์เพื่อตรวจสอบคำขอ"
        };

        // ส่งข้อความให้ Admin ทุกคน
        const results = await Promise.allSettled(
            admins.map(async (admin) => {
                const response = await fetch(
                    "https://api.line.me/v2/bot/message/push",
                    {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                            Authorization: `Bearer ${accessToken}`
                        },
                        body: JSON.stringify({
                            to: admin.LineUserID,
                            messages: [message]
                        })
                    }
                );

                if (!response.ok) {
                    const errorText = await response.text();

                    throw new Error(
                        `Admin ${admin.UserID}: ${response.status} ${errorText}`
                    );
                }

                return admin.UserID;
            })
        );

        results.forEach((result, index) => {
            if (result.status === "fulfilled") {
                console.log(
                    `[LINE NOTIFICATION] Sent to Admin ${result.value}`
                );
            } else {
                console.error(
                    `[LINE NOTIFICATION] Failed for Admin ${admins[index].UserID}:`,
                    result.reason
                );
            }
        });

    } catch (error) {
        console.error(
            "[LINE NOTIFICATION] Notification process error:",
            error
        );
    }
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

        
        // แจ้งเตือน Admin ทุกคนหลังบันทึกคำขอสมัครสำเร็จ
        await notifyAdminsNewRegistration({
            RequestID: result.insertId,
            CustomerCode: customer.CustomerCode,
            HouseNo: houseNo,
            Username: username
        });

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
        // กำหนด Idle Timeout เริ่มต้น 30 นาที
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
                DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 30 MINUTE)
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
                expiresIn: "30d",
                issuer: "smart-village",
                algorithm: "HS256"
            }
        );

        return res.json({
            message: "เข้าสู่ระบบสำเร็จ",
            token,
            session: {
                SessionID: sessionId,
                IdleTimeoutMinutes: 30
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

        const { lineIdToken } = req.body;

        // 1. ตรวจสอบ ID Token
        if (
            !lineIdToken ||
            typeof lineIdToken !== "string"
        ) {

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

            return res.status(401).json({
                message: "การยืนยันตัวตนผ่าน LINE ไม่สำเร็จ กรุณาลองใหม่"
            });
        }

        const lineUserId = lineIdentity.LineUserID;


        // ค้นหาบัญชีลูกบ้านที่ผูกกับ LINE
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


        // 8. ไม่พบบัญชีที่เชื่อมกับ LINE
        if (users.length === 0) {

            return res.status(404).json({
                message: "ไม่พบบัญชีลูกบ้านที่เชื่อมต่อกับ LINE นี้ กรุณาตรวจสอบบัญชีหรือติดต่อเจ้าหน้าที่"
            });
        }

        const user = users[0];


        // 9. ตรวจสอบสถานะบัญชี
        if (user.Status !== "Active") {

            return res.status(403).json({
                message: "บัญชีของคุณยังไม่พร้อมใช้งาน กรุณาติดต่อผู้ดูแลระบบ"
            });
        }

        // 10. สร้าง Session ID ใหม่
        const sessionId = randomUUID();

        const deviceInfo = String(
            req.headers["user-agent"] || "Unknown device"
        ).slice(0, 255);

        // บันทึก Session ลงฐานข้อมูล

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
                DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 30 MINUTE)
             )`,
            [
                sessionId,
                user.UserID,
                deviceInfo
            ]
        );


        // 12. สร้าง JWT ด้วยรูปแบบเดียวกับ Username / Password
        const token = jwt.sign(
            {
                sub: String(user.UserID),
                role: user.Role,
                sid: sessionId
            },
            process.env.JWT_SECRET,
            {
                expiresIn: "30d",
                issuer: "smart-village",
                algorithm: "HS256"
            }
        );


        // 13. ส่งผลการเข้าสู่ระบบกลับ Frontend
        return res.status(200).json({
            message: "เข้าสู่ระบบด้วย LINE สำเร็จ",
            token,
            session: {
                SessionID: sessionId,
                IdleTimeoutMinutes: 30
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
// รีเซ็ตรหัสผ่านลูกบ้านผ่าน LINE
// POST /api/auth/password-reset/verify-line
// ==========================================

export async function verifyLinePasswordReset(req, res) {
    try {
        const { Username, lineIdToken } = req.body;

        if (
            !Username ||
            typeof Username !== "string" ||
            !Username.trim() ||
            Username.trim().length > 50 ||
            !lineIdToken ||
            typeof lineIdToken !== "string"
        ) {
            return res.status(400).json({
                message: "กรุณากรอกชื่อผู้ใช้และยืนยันตัวตนผ่าน LINE"
            });
        }

        if (!process.env.LINE_CHANNEL_ID) {
            return res.status(500).json({
                message: "ระบบ LINE Login ยังไม่ได้ตั้งค่า"
            });
        }

        // ตรวจสอบ LINE ID Token กับ LINE Server
        const lineIdentity = await verifyLineIdToken(lineIdToken);

        if (!lineIdentity?.LineUserID) {
            return res.status(401).json({
                message: "การยืนยันตัวตนผ่าน LINE ไม่สำเร็จ"
            });
        }

        // ค้นหาบัญชีลูกบ้านที่ตรงกับ Username และ LINE
        const [users] = await pool.execute(
            `SELECT UserID, Username, Role, Status
             FROM users
             WHERE Username = ?
               AND LineUserID = ?
               AND Role = 'Resident'
             LIMIT 1`,
            [
                Username.trim(),
                lineIdentity.LineUserID
            ]
        );

        if (
            users.length === 0 ||
            users[0].Status !== "Active"
        ) {
            return res.status(401).json({
                message: "ไม่สามารถยืนยันบัญชีได้ กรุณาตรวจสอบข้อมูล"
            });
        }

        const user = users[0];

        // สร้าง Token แบบสุ่มที่คาดเดาไม่ได้
        const resetToken = randomBytes(32).toString("hex");

        // จัดเก็บเฉพาะ SHA-256 Hash ลงฐานข้อมูล
        const tokenHash = createHash("sha256")
            .update(resetToken)
            .digest("hex");

        const connection = await pool.getConnection();

        try {
            await connection.beginTransaction();

            // ล็อกบัญชีผู้ใช้ระหว่างสร้าง Reset Token
            const [lockedUsers] = await connection.execute(
                `SELECT UserID
                 FROM users
                 WHERE UserID = ?
                   AND Role = 'Resident'
                   AND Status = 'Active'
                 LIMIT 1
                 FOR UPDATE`,
                [user.UserID]
            );

            if (lockedUsers.length === 0) {
                await connection.rollback();

                return res.status(401).json({
                    message: "ไม่สามารถยืนยันบัญชีได้ กรุณาตรวจสอบข้อมูล"
                });
            }

            // ยกเลิก Reset Token เก่าที่ยังไม่ได้ใช้
            await connection.execute(
                `UPDATE password_reset_tokens
                 SET UsedAt = CURRENT_TIMESTAMP
                 WHERE UserID = ?
                   AND UsedAt IS NULL`,
                [user.UserID]
            );

            // สร้าง Token ใหม่ อายุ 5 นาที
            await connection.execute(
                `INSERT INTO password_reset_tokens
                 (UserID, TokenHash, ExpiresAt)
                 VALUES (
                    ?,
                    ?,
                    DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 5 MINUTE)
                 )`,
                [user.UserID, tokenHash]
            );

            await connection.commit();

        } catch (error) {
            await connection.rollback();
            throw error;

        } finally {
            connection.release();
        }

        return res.json({
            success: true,
            message: "ยืนยันตัวตนสำเร็จ กรุณาตั้งรหัสผ่านใหม่",
            resetToken,
            expiresIn: 300
        });

    } catch (error) {
        console.error("Password reset verification error:", error);

        return res.status(500).json({
            message: "ไม่สามารถดำเนินการรีเซ็ตรหัสผ่านได้"
        });
    }
}


// ==========================================
// ยืนยันการเปลี่ยนรหัสผ่านใหม่
// POST /api/auth/password-reset/confirm
// ==========================================

export async function confirmPasswordReset(req, res) {
    let connection;

    try {
        const { resetToken, newPassword } = req.body;

        if (
            !resetToken ||
            typeof resetToken !== "string" ||
            !newPassword ||
            typeof newPassword !== "string"
        ) {
            return res.status(400).json({
                message: "กรุณากรอกข้อมูลให้ครบถ้วน"
            });
        }

        if (!/^[a-f0-9]{64}$/i.test(resetToken)) {
            return res.status(400).json({
                message: "Reset Token ไม่ถูกต้องหรือหมดอายุ"
            });
        }
        const passwordBytes = Buffer.byteLength(newPassword, "utf8");

        if (newPassword.length < 8 || passwordBytes > 72) {
            return res.status(400).json({
                message: "รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร และมีขนาดไม่เกิน 72 bytes"
            });
        }

        const tokenHash = createHash("sha256")
            .update(resetToken)
            .digest("hex");

        connection = await pool.getConnection();
        await connection.beginTransaction();

        // ล็อก Token เพื่อป้องกันการใช้ซ้ำพร้อมกัน
        const [tokens] = await connection.execute(
            `SELECT ResetID, UserID
             FROM password_reset_tokens
             WHERE TokenHash = ?
               AND UsedAt IS NULL
               AND ExpiresAt > CURRENT_TIMESTAMP
             LIMIT 1
             FOR UPDATE`,
            [tokenHash]
        );

        if (tokens.length === 0) {
            await connection.rollback();

            return res.status(400).json({
                message: "Reset Token ไม่ถูกต้อง ถูกใช้แล้ว หรือหมดอายุ"
            });
        }

        const reset = tokens[0];

        // เข้ารหัสรหัสผ่านหลังตรวจสอบ Token แล้ว เพื่อลดภาระจากคำขอ Token ที่ไม่ถูกต้อง
        const passwordHash = await bcrypt.hash(newPassword, 12);

        // เปลี่ยนรหัสผ่าน
        const [updateResult] = await connection.execute(
            `UPDATE users
             SET PasswordHash = ?,
                 UpdatedAt = CURRENT_TIMESTAMP
             WHERE UserID = ?
               AND Role = 'Resident'
               AND Status = 'Active'`,
            [
                passwordHash,
                reset.UserID
            ]
        );

        if (updateResult.affectedRows !== 1) {
            throw new Error("ไม่สามารถเปลี่ยนรหัสผ่านได้");
        }

        // ทำเครื่องหมายว่า Token ถูกใช้แล้ว
        await connection.execute(
            `UPDATE password_reset_tokens
             SET UsedAt = CURRENT_TIMESTAMP
             WHERE ResetID = ?
               AND UsedAt IS NULL`,
            [reset.ResetID]
        );

        // ยกเลิก Session เดิมทุกอุปกรณ์
        await connection.execute(
            `UPDATE user_sessions
             SET RevokedAt = CURRENT_TIMESTAMP
             WHERE UserID = ?
               AND RevokedAt IS NULL`,
            [reset.UserID]
        );

        // ยกเลิก Reset Token อื่นทั้งหมดของบัญชีนี้
        await connection.execute(
            `UPDATE password_reset_tokens
             SET UsedAt = CURRENT_TIMESTAMP
             WHERE UserID = ?
               AND UsedAt IS NULL`,
            [reset.UserID]
        );

        await connection.commit();

        return res.json({
            success: true,
            message: "เปลี่ยนรหัสผ่านสำเร็จ กรุณาเข้าสู่ระบบใหม่"
        });

    } catch (error) {
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                console.error("Password reset rollback error:", rollbackError);
            }
        }

        console.error("Confirm password reset error:", error);

        return res.status(500).json({
            message: "ไม่สามารถเปลี่ยนรหัสผ่านได้"
        });

    } finally {
        if (connection) {
            connection.release();
        }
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
// ต่ออายุ Session อีก 30 นาที
// POST /api/auth/session/extend
// ต่อได้เฉพาะ Session ที่ยังไม่หมดอายุ
// ==========================================

export async function extendSession(req, res) {
    let connection;

    try {
        const sessionId = req.user?.SessionID;
        const userId = req.user?.UserID;

        if (!sessionId || !userId) {
            return res.status(401).json({
                message: "ไม่พบข้อมูล Session",
                code: "SESSION_INVALID"
            });
        }

        connection = await pool.getConnection();

        await connection.beginTransaction();

        // ล็อก Session ปัจจุบัน ป้องกันการต่ออายุพร้อมกัน
        const [sessions] = await connection.execute(
            `SELECT SessionID
             FROM user_sessions
             WHERE SessionID = ?
               AND UserID = ?
               AND RevokedAt IS NULL
               AND ExpiresAt > CURRENT_TIMESTAMP
             LIMIT 1
             FOR UPDATE`,
            [sessionId, userId]
        );

        if (sessions.length === 0) {
            await connection.rollback();

            return res.status(401).json({
                message: "Session หมดอายุแล้ว กรุณาเข้าสู่ระบบใหม่",
                code: "SESSION_EXPIRED"
            });
        }

        // ต่ออายุ Session อีก 30 นาที
        const [result] = await connection.execute(
            `UPDATE user_sessions
             SET
                 LastActivityAt = CURRENT_TIMESTAMP,
                 ExpiresAt = DATE_ADD(
                     CURRENT_TIMESTAMP,
                     INTERVAL 30 MINUTE
                 )
             WHERE SessionID = ?
               AND UserID = ?
               AND RevokedAt IS NULL
               AND ExpiresAt > CURRENT_TIMESTAMP`,
            [sessionId, userId]
        );

        if (result.affectedRows !== 1) {
            await connection.rollback();

            return res.status(401).json({
                message: "Session หมดอายุแล้ว กรุณาเข้าสู่ระบบใหม่",
                code: "SESSION_EXPIRED"
            });
        }

        // อ่านเวลาคงเหลือหลังต่ออายุ
        const [updatedSessions] = await connection.execute(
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

        if (updatedSessions.length === 0) {
            await connection.rollback();

            return res.status(401).json({
                message: "ไม่พบ Session กรุณาเข้าสู่ระบบใหม่",
                code: "SESSION_INVALID"
            });
        }

        await connection.commit();

        return res.json({
            message: "ต่ออายุ Session สำเร็จ",
            active: true,
            session: updatedSessions[0]
        });

    } catch (error) {
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                console.error(
                    "Extend session rollback error:",
                    rollbackError
                );
            }
        }

        console.error("Extend session error:", error);

        return res.status(500).json({
            message: "ไม่สามารถต่ออายุ Session ได้"
        });

    } finally {
        if (connection) {
            connection.release();
        }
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

        
        // อัปเดตข้อมูลลูกบ้านจากคำขอสมัครสมาชิก
        await connection.execute(
            `UPDATE customers
            SET HouseNo = ?,
                Phone = ?,
                UpdatedAt = CURRENT_TIMESTAMP
            WHERE CustomerID = ?`,
            [
                request.HouseNo,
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