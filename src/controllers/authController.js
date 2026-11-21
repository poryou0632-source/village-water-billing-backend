import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { pool } from "../config/db.js";


// ==========================================
// ตรวจสอบ LINE ID Token กับ LINE Server
// ==========================================
async function verifyLineIdToken(idToken) {
    if (!process.env.LINE_CHANNEL_ID) {
        throw new Error("LINE_CHANNEL_ID is not configured");
    }

    if (!idToken || typeof idToken !== "string") {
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

    if (!response.ok) {
        return null;
    }

    const data = await response.json();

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

        // 1. ตรวจสอบข้อมูลที่จำเป็น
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

        // 2. ตรวจสอบ LINE ID Token กับ LINE Server
        const lineIdentity = await verifyLineIdToken(lineIdToken);

        if (!lineIdentity) {
            return res.status(401).json({
                message: "การยืนยันตัวตนผ่าน LINE ไม่สำเร็จ กรุณาเข้าสู่ระบบใหม่"
            });
        }

        const lineUserID = lineIdentity.LineUserID;

        // 3. ค้นหาลูกบ้านจาก CustomerCode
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

        // 4. ตรวจสอบว่าลูกบ้านมีบัญชีแล้วหรือไม่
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

        // 5. ตรวจสอบคำขอสมัครซ้ำของลูกบ้าน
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

        // 6. ตรวจสอบ LINE Account ว่าถูกใช้งานแล้วหรือไม่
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

        // 7. ตรวจสอบ Username ซ้ำ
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

        // 8. เข้ารหัส Password
        const passwordHash = await bcrypt.hash(
            String(Password),
            12
        );

        // 9. บันทึกคำขอสมัครสมาชิก
        await pool.execute(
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
            status: "Pending"
        });

    } catch (error) {
        console.error("Registration error:", error);

        return res.status(500).json({
            message: "เกิดข้อผิดพลาดในการสมัครสมาชิก"
        });
    }
}

// POST /api/auth/login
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
            `SELECT UserID, CustomerID, Username, PasswordHash, Role, Status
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

        const token = jwt.sign(
            {
                sub: String(user.UserID),
                role: user.Role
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


/**
 * GET /api/auth/admin/registration-requests
 * แสดงรายการคำขอสมัครสมาชิกให้ Admin ตรวจสอบ
 */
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

/**
 * PATCH /api/auth/admin/registration-requests/:requestId/review
 * อนุมัติหรือปฏิเสธคำขอ โดย Admin เท่านั้น
 */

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

        connection = await pool.getConnection();
        await connection.beginTransaction();

        // ล็อกคำขอ ป้องกันการอนุมัติซ้ำ
        const [requests] = await connection.execute(
            `SELECT RequestID, CustomerID, Phone, HouseNo, Status
             FROM registration_requests
             WHERE RequestID = ?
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
                message: "คำขอนี้ได้รับการตรวจสอบไปแล้ว"
            });
        }

        // อัปเดตสถานะคำขอ
        const [updateResult] = await connection.execute(
            `UPDATE registration_requests
             SET Status = ?,
                 ReviewedBy = ?,
                 ReviewedAt = CURRENT_TIMESTAMP,
                 ReviewRemark = ?
             WHERE RequestID = ?
               AND Status = 'Pending'`,
            [
                decision,
                req.user.UserID,
                remark?.trim() || null,
                requestId
            ]
        );

        if (updateResult.affectedRows !== 1) {
            throw new Error("ไม่สามารถอัปเดตสถานะคำขอได้");
        }

        // เมื่ออนุมัติ ให้อัปเดตเบอร์โทรศัพท์ใน Customers
        if (decision === "Approved") {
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
        }

        await connection.commit();

        return res.json({
            message: decision === "Approved"
                ? "อนุมัติคำขอแล้ว และบันทึกเบอร์โทรศัพท์ลูกบ้านเรียบร้อย"
                : "ปฏิเสธคำขอสมัครสมาชิกแล้ว",
            RequestID: requestId,
            status: decision
        });

    } catch (error) {
        if (connection) {
            await connection.rollback();
        }

        console.error("Review registration request error:", error);

        return res.status(500).json({
            message: "ไม่สามารถตรวจสอบคำขอสมัครสมาชิกได้"
        });

    } finally {
        if (connection) {
            connection.release();
        }
    }
}

/**
 * GET /api/auth/admin/registration-requests/:requestId
 * ดูรายละเอียดคำขอสมัครสมาชิก 1 รายการ เฉพาะ Admin
 */
export async function getRegistrationRequestById(req, res) {
    try {
        const requestId = Number(req.params.requestId);

        if (!Number.isSafeInteger(requestId) || requestId <= 0) {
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
                r.PhoneVerifiedAt,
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


/**
 * POST /api/auth/registration-requests/:requestId/send-otp
 * สร้าง OTP สำหรับคำขอที่ Admin อนุมัติแล้ว
 * โหมดพัฒนาเท่านั้น: ส่ง devOTP กลับเพื่อใช้ทดสอบ
 */
export async function sendRegistrationOTP(req, res) {
    try {
        const requestId = Number(req.params.requestId);

        if (!Number.isSafeInteger(requestId) || requestId <= 0) {
            return res.status(400).json({
                message: "RequestID ไม่ถูกต้อง"
            });
        }

        const [requests] = await pool.execute(
            `SELECT RequestID, Status, PhoneVerifiedAt, OTPSentAt
             FROM registration_requests
             WHERE RequestID = ?
             LIMIT 1`,
            [requestId]
        );

        if (requests.length === 0) {
            return res.status(404).json({
                message: "ไม่พบคำขอสมัครสมาชิก"
            });
        }

        const request = requests[0];

        if (request.Status !== "Approved") {
            return res.status(409).json({
                message: "ส่ง OTP ได้เฉพาะคำขอที่ได้รับอนุมัติแล้ว"
            });
        }

        if (request.PhoneVerifiedAt) {
            return res.status(409).json({
                message: "เบอร์โทรศัพท์นี้ได้รับการยืนยันแล้ว"
            });
        }
        
        // เว้นระยะการส่ง OTP อย่างน้อย 60 วินาที
        const [rateLimitRows] = await pool.execute(
            `SELECT TIMESTAMPDIFF(
                SECOND,
                OTPSentAt,
                UTC_TIMESTAMP()
            ) AS SecondsSinceLastSent
             FROM registration_requests
             WHERE RequestID = ?
             LIMIT 1`,
            [requestId]
        );

        if (rateLimitRows.length === 0) {
            return res.status(404).json({
                message: "ไม่พบคำขอสมัครสมาชิก"
            });
        }

        const secondsSinceLastSent =
            rateLimitRows[0].SecondsSinceLastSent;

        if (
            secondsSinceLastSent !== null &&
            Number(secondsSinceLastSent) < 60
        ) {
            return res.status(429).json({
                message: "กรุณารอก่อนขอ OTP ใหม่",
                retryAfterSeconds: Math.max(
                    1,
                    60 - Number(secondsSinceLastSent)
                )
            });
        }


        // สร้าง OTP ตัวเลข 6 หลัก
        const otp = crypto
            .randomInt(0, 1_000_000)
            .toString()
            .padStart(6, "0");

        // เก็บเฉพาะค่าแฮช ไม่เก็บ OTP จริง
        const otpHash = await bcrypt.hash(otp, 10);

        const [result] = await pool.execute(
            `UPDATE registration_requests
             SET OTPHash = ?,
                 OTPExpiresAt = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 5 MINUTE),
                 OTPAttempts = 0,
                 OTPSentAt = UTC_TIMESTAMP()
             WHERE RequestID = ?
               AND Status = 'Approved'
               AND PhoneVerifiedAt IS NULL`,
            [otpHash, requestId]
        );

        if (result.affectedRows === 0) {
            return res.status(409).json({
                message: "ไม่สามารถสร้าง OTP ได้ กรุณาตรวจสอบสถานะคำขอ"
            });
        }

        const response = {
            message: "สร้าง OTP แล้ว รหัสมีอายุ 5 นาที",
            RequestID: requestId,
            expiresInSeconds: 300
        };

        // ใช้ทดสอบเฉพาะ Development เท่านั้น
        // Production ต้องเชื่อม SMS Provider และห้ามคืน OTP ใน response
        if (process.env.NODE_ENV !== "production") {
            response.devOTP = otp;
        }

        return res.json(response);
    } catch (error) {
        console.error("Send registration OTP error:", error);

        return res.status(500).json({
            message: "ไม่สามารถสร้าง OTP ได้"
        });
    }
}

/**
 * POST /api/auth/registration-requests/:requestId/verify-otp
 * ตรวจสอบ OTP และบันทึก PhoneVerifiedAt
 * ยังไม่สร้างบัญชี Resident ในฟังก์ชันนี้
 */
export async function verifyRegistrationOTP(req, res) {
    try {
        const requestId = Number(req.params.requestId);
        const otp = String(req.body?.otp ?? "").trim();

        if (!Number.isSafeInteger(requestId) || requestId <= 0) {
            return res.status(400).json({
                message: "RequestID ไม่ถูกต้อง"
            });
        }

        if (!/^\d{6}$/.test(otp)) {
            return res.status(400).json({
                message: "กรุณากรอก OTP ตัวเลข 6 หลัก"
            });
        }

        const [requests] = await pool.execute(
            `SELECT
                RequestID,
                Status,
                PhoneVerifiedAt,
                OTPHash,
                OTPExpiresAt,
                OTPAttempts
             FROM registration_requests
             WHERE RequestID = ?
             LIMIT 1`,
            [requestId]
        );

        if (requests.length === 0) {
            return res.status(404).json({
                message: "ไม่พบคำขอสมัครสมาชิก"
            });
        }

        const request = requests[0];

        if (request.Status !== "Approved") {
            return res.status(409).json({
                message: "คำขอนี้ยังไม่ได้รับอนุมัติ"
            });
        }

        if (request.PhoneVerifiedAt) {
            return res.status(409).json({
                message: "เบอร์โทรศัพท์นี้ได้รับการยืนยันแล้ว"
            });
        }

        if (!request.OTPHash || !request.OTPExpiresAt) {
            return res.status(400).json({
                message: "กรุณาขอ OTP ก่อน"
            });
        }

        const [expiryRows] = await pool.execute(
    `SELECT OTPExpiresAt <= UTC_TIMESTAMP() AS IsExpired
     FROM registration_requests
     WHERE RequestID = ?
     LIMIT 1`,
    [requestId]
);

if (
    expiryRows.length === 0 ||
    Number(expiryRows[0].IsExpired) === 1
) {
    await pool.execute(
        `UPDATE registration_requests
         SET OTPHash = NULL,
             OTPExpiresAt = NULL,
             OTPAttempts = 0
         WHERE RequestID = ?
           AND PhoneVerifiedAt IS NULL`,
        [requestId]
    );

    return res.status(400).json({
        message: "OTP หมดอายุแล้ว กรุณาขอรหัสใหม่"
    });
}

        if (Number(request.OTPAttempts) >= 5) {
            return res.status(429).json({
                message: "กรอก OTP ผิดครบจำนวนที่กำหนดแล้ว กรุณาขอรหัสใหม่"
            });
        }


        const matches = await bcrypt.compare(
            otp,
            request.OTPHash
        );

        if (!matches) {
            const [attemptResult] = await pool.execute(
                `UPDATE registration_requests
                 SET OTPAttempts = OTPAttempts + 1
                 WHERE RequestID = ?
                   AND Status = 'Approved'
                   AND PhoneVerifiedAt IS NULL
                   AND OTPAttempts < 5`,
                [requestId]
            );

            if (attemptResult.affectedRows === 0) {
                return res.status(429).json({
                    message: "กรอก OTP ผิดครบจำนวนที่กำหนดแล้ว"
                });
            }

            return res.status(400).json({
                message: "OTP ไม่ถูกต้อง",
                attemptsRemaining: Math.max(
                    0,
                    4 - Number(request.OTPAttempts)
                )
            });
        }
        
if (!process.env.JWT_SECRET) {
    console.error("JWT_SECRET is not configured");

    return res.status(500).json({
        message: "ระบบยืนยันตัวตนยังไม่ได้ตั้งค่า"
    });
}

    
        // สร้าง Registration Token สำหรับคำขอนี้
        const registrationToken = jwt.sign(
            {
                sub: String(requestId),
                purpose: "registration-complete"
            },
            process.env.JWT_SECRET,
            {
                expiresIn: "24h",
                issuer: "smart-village",
                algorithm: "HS256"
            }
        );

        // เก็บเฉพาะ SHA-256 Hash ของ Token
        const registrationTokenHash = crypto
            .createHash("sha256")
            .update(registrationToken)
            .digest("hex");

        // ยืนยัน OTP และบันทึก Hash ของ Token ในคำสั่งเดียวกัน
        const [updateResult] = await pool.execute(
            `UPDATE registration_requests
             SET PhoneVerifiedAt = UTC_TIMESTAMP(),
                 OTPHash = NULL,
                 OTPExpiresAt = NULL,
                 OTPAttempts = 0,
                 RegistrationTokenHash = ?
             WHERE RequestID = ?
               AND Status = 'Approved'
               AND PhoneVerifiedAt IS NULL
               AND OTPHash = ?
               AND OTPExpiresAt > UTC_TIMESTAMP()`,
            [
                registrationTokenHash,
                requestId,
                request.OTPHash
            ]
        );

        if (updateResult.affectedRows !== 1) {
            return res.status(409).json({
                message: "สถานะคำขอเปลี่ยนแปลงแล้ว กรุณาตรวจสอบอีกครั้ง"
            });
        }

        return res.json({
            message: "ยืนยันเบอร์โทรศัพท์สำเร็จ",
            RequestID: requestId,
            phoneVerified: true,
            accountCreated: false,
            registrationToken
        });

    } catch (error) {
        console.error("Verify registration OTP error:", error);

        return res.status(500).json({
            message: "ไม่สามารถตรวจสอบ OTP ได้"
        });
    }
}


/**
 * POST /api/auth/registration-requests/:requestId/complete
 * สร้างบัญชี Resident หลัง Admin อนุมัติ
 * โดยยืนยันตัวตนผ่าน LINE ID Token
 */

export async function completeRegistration(req, res) {
    const requestId = Number(req.params.requestId);

    if (!Number.isSafeInteger(requestId) || requestId <= 0) {
        return res.status(400).json({
            message: "RequestID ไม่ถูกต้อง"
        });
    }

    // ตรวจสอบ LINE ID Token
    const lineIdToken = req.body?.lineIdToken;

    let lineIdentity;

    try {
        lineIdentity = await verifyLineIdToken(lineIdToken);
    } catch (error) {
        console.error("LINE verification error:", error);

        return res.status(502).json({
            message: "ไม่สามารถเชื่อมต่อระบบยืนยันตัวตน LINE ได้"
        });
    }

    if (!lineIdentity || !lineIdentity.LineUserID) {
        return res.status(401).json({
            message: "LINE ID Token ไม่ถูกต้อง กรุณาเข้าสู่ระบบ LINE ใหม่"
        });
    }

    const lineUserID = lineIdentity.LineUserID;

    let connection;

    try {
        connection = await pool.getConnection();
        await connection.beginTransaction();

        // ล็อกคำขอและตรวจสอบสถานะลูกบ้าน
        const [requests] = await connection.execute(
            `SELECT
                r.RequestID,
                r.CustomerID,
                r.Username,
                r.PasswordHash,
                r.Status,
                r.LineUserID,
                c.Status AS CustomerStatus
             FROM registration_requests r
             INNER JOIN customers c
                ON r.CustomerID = c.CustomerID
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

        // ต้องได้รับอนุมัติจาก Admin ก่อน
        if (request.Status !== "Approved") {
            await connection.rollback();

            return res.status(409).json({
                message: request.Status === "Completed"
                    ? "คำขอนี้สร้างบัญชีแล้ว"
                    : "คำขอสมัครสมาชิกยังไม่ได้รับอนุมัติ"
            });
        }

        // ตรวจสอบว่าลูกบ้านยัง Active
        if (request.CustomerStatus !== "Active") {
            await connection.rollback();

            return res.status(403).json({
                message: "บัญชีลูกบ้านนี้ไม่สามารถสมัครสมาชิกได้"
            });
        }

        // ตรวจสอบ LINE User ID ว่าตรงกับตอนยื่นคำขอ
        if (
            !request.LineUserID ||
            request.LineUserID !== lineUserID
        ) {
            await connection.rollback();

            return res.status(403).json({
                message: "บัญชี LINE ไม่ตรงกับบัญชีที่ใช้สมัครสมาชิก"
            });
        }

        // ตรวจสอบบัญชีซ้ำ
        const [existingUsers] = await connection.execute(
            `SELECT UserID
             FROM users
             WHERE CustomerID = ?
                OR Username = ?
                OR LineUserID = ?
             LIMIT 1`,
            [
                request.CustomerID,
                request.Username,
                lineUserID
            ]
        );

        if (existingUsers.length > 0) {
            await connection.rollback();

            return res.status(409).json({
                message: "พบบัญชีลูกบ้าน ชื่อผู้ใช้ หรือบัญชี LINE นี้อยู่แล้ว"
            });
        }

        // สร้างบัญชี Resident พร้อมบันทึก LINE User ID
        const [userResult] = await connection.execute(
            `INSERT INTO users
                (CustomerID, Username, PasswordHash, LineUserID, Role, Status)
             VALUES (?, ?, ?, ?, 'Resident', 'Active')`,
            [
                request.CustomerID,
                request.Username,
                request.PasswordHash,
                lineUserID
            ]
        );

        // เปลี่ยนสถานะคำขอเป็น Completed
        const [updateResult] = await connection.execute(
            `UPDATE registration_requests
             SET Status = 'Completed',
                 RegistrationTokenHash = NULL,
                 OTPHash = NULL,
                 OTPExpiresAt = NULL,
                 UpdatedAt = UTC_TIMESTAMP()
             WHERE RequestID = ?
               AND Status = 'Approved'
               AND LineUserID = ?`,
            [
                requestId,
                lineUserID
            ]
        );

        if (updateResult.affectedRows !== 1) {
            throw new Error("ไม่สามารถอัปเดตสถานะคำขอได้");
        }

        await connection.commit();

        return res.status(201).json({
            message: "สร้างบัญชีลูกบ้านสำเร็จ",
            RequestID: requestId,
            UserID: userResult.insertId,
            Username: request.Username,
            Role: "Resident",
            accountCreated: true
        });

    } catch (error) {
        if (connection) {
            await connection.rollback();
        }

        if (error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({
                message: "บัญชีหรือบัญชี LINE นี้มีอยู่แล้ว"
            });
        }

        console.error("Complete registration error:", error);

        return res.status(500).json({
            message: "ไม่สามารถสร้างบัญชีลูกบ้านได้"
        });

    } finally {
        if (connection) {
            connection.release();
        }
    }
}
