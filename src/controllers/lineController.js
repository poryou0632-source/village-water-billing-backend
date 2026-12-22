
import crypto from "node:crypto";
import { pool } from "../config/db.js";

// ==========================================
// CONSTANTS
// ==========================================
const LINK_TOKEN_EXPIRY_MINUTES = 5;
const LINK_TOKEN_LENGTH = 10;

// ADMIN LINE PAIRING
const ADMIN_PAIRING_EXPIRY_MINUTES = 5;
const ADMIN_PAIRING_TOKEN_LENGTH = 10;
// ==========================================
// HELPER: HASH TOKEN
// ==========================================

function hashToken(token) {
    return crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");
}

// ==========================================
// HELPER: GENERATE RANDOM TOKEN
// ==========================================

function generateLinkToken() {
    return crypto
        .randomBytes(5)
        .toString("hex")
        .toUpperCase();
}
// Generate Admin Pairing Token
function generateAdminPairingToken() {
    return crypto
        .randomBytes(5)
        .toString("hex")
        .toUpperCase();
}
// ==========================================
// HELPER: VERIFY LINE WEBHOOK SIGNATURE
// ==========================================

function verifyLineSignature(rawBody, signature) {
    const channelSecret = process.env.LINE_MESSAGING_CHANNEL_SECRET;

    if (!channelSecret || !signature || !Buffer.isBuffer(rawBody)) {
        return false;
    }

    const expectedSignature = crypto
        .createHmac("sha256", channelSecret)
        .update(rawBody)
        .digest();

    let receivedSignature;

    try {
        receivedSignature = Buffer.from(signature, "base64");
    } catch {
        return false;
    }

    if (receivedSignature.length !== expectedSignature.length) {
        return false;
    }

    return crypto.timingSafeEqual(
        receivedSignature,
        expectedSignature
    );
}


// ==========================================
// HELPER: REPLY MESSAGE TO LINE
// ==========================================

async function replyLineMessage(replyToken, message) {
    const accessToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;

    if (!accessToken) {
        console.error(
            "LINE_CHANNEL_ACCESS_TOKEN is not configured."
        );
        return false;
    }

    try {
        const messageObject =
            typeof message === "string"
                ? {
                    type: "text",
                    text: message
                }
                : message;

        const response = await fetch(
            "https://api.line.me/v2/bot/message/reply",
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${accessToken}`
                },
                body: JSON.stringify({
                    replyToken,
                    messages: [messageObject]
                })
            }
        );

        if (!response.ok) {
            const errorText = await response.text();

            console.error(
                "LINE Reply API Error:",
                response.status,
                errorText
            );

            return false;
        }

        return true;

    } catch (error) {
        console.error(
            "LINE Reply Error:",
            error.message
        );

        return false;
    }
}

function buildGuideMenu() {
    const topics = [
        ["สมัครสมาชิก", "register"],
        ["เข้าสู่ระบบ", "login"],
        ["ประวัติการใช้น้ำ", "history"],
        ["วิธีชำระค่าน้ำ", "payment"],
        ["ตรวจสอบบิลค่าน้ำ", "bill"]
    ];

    return {
        type: "flex",
        altText: "คู่มือการใช้งานระบบค่าน้ำโสกเดื่อ",
        contents: {
            type: "bubble",
            size: "giga",
            header: {
                type: "box",
                layout: "vertical",
                backgroundColor: "#E8F5E9",
                paddingAll: "18px",
                contents: [
                    {
                        type: "text",
                        text: "💧 คู่มือการใช้งาน",
                        weight: "bold",
                        size: "xl",
                        color: "#164B38"
                    },
                    {
                        type: "text",
                        text: "ระบบค่าน้ำหมู่บ้านโสกเดื่อ",
                        size: "sm",
                        color: "#527568",
                        margin: "sm"
                    }
                ]
            },
            body: {
                type: "box",
                layout: "vertical",
                spacing: "md",
                paddingAll: "16px",
                contents: [
                    {
                        type: "text",
                        text: "เลือกหัวข้อที่ต้องการศึกษา",
                        size: "sm",
                        color: "#666666",
                        wrap: true
                    },
                    ...topics.map(([label, id], index) => ({
                        type: "button",
                        style: "secondary",
                        height: "md",
                        color: "#EAF3EE",
                        action: {
                            type: "postback",
                            label: `${index + 1}. ${label}`,
                            data: `action=guide&topic=${id}`,
                            displayText: `คู่มือ${label}`
                        }
                    }))
                ]
            },
            footer: {
                type: "box",
                layout: "vertical",
                contents: [
                    {
                        type: "text",
                        text: "หากต้องการความช่วยเหลือเพิ่มเติม กรุณาใช้เมนู “ติดต่อเจ้าหน้าที่” บน Rich Menu",
                        size: "xs",
                        color: "#888888",
                        wrap: true
                    }
                ]
            }
        }
    };
}

const GUIDE_CONTENT = {
    register:
        "💧 วิธีสมัครสมาชิก\n\n" +
        "1. เปิดเมนู LINE แล้วกด “บัญชีของฉัน”\n" +
        "2. เลือกสมัครสมาชิกผ่าน LINE\n" +
        "3. กรอกรหัสผู้ใช้น้ำ (CustomerCode) ให้ตรงกับที่ระบุในบิลทุกตัวอักษร เช่น S001\n" +
        "4. กรอกบ้านเลขที่ เบอร์โทรศัพท์ ชื่อผู้ใช้ และรหัสผ่าน\n" +
        "5. ส่งคำขอสมัครและรอเจ้าหน้าที่อนุมัติ\n\n" +
        "เมื่อได้รับอนุมัติแล้วจึงจะสามารถเข้าสู่ระบบได้",

    login:
        "🔐 วิธีเข้าสู่ระบบ\n\n" +
        "1. เปิด LINE OA แล้วกดเมนู “บัญชีของฉัน”\n" +
        "2. เข้าสู่หน้าระบบค่าน้ำ\n" +
        "3. เลือกเข้าสู่ระบบด้วย LINE หรือกรอกชื่อผู้ใช้และรหัสผ่านที่สมัครไว้\n" +
        "4. กดเข้าสู่ระบบ\n\n" +
        "หมายเหตุ: การสมัครสมาชิกต้องได้รับอนุมัติจากเจ้าหน้าที่ก่อน",

    history:
        "📊 วิธีดูประวัติการใช้น้ำ\n\n" +
        "1. เปิด Rich Menu ใน LINE\n" +
        "2. เลือก “ประวัติการใช้น้ำ”\n" +
        "3. เข้าสู่ระบบหากระบบร้องขอ\n" +
        "4. ตรวจสอบข้อมูลการใช้น้ำย้อนหลังตามที่ระบบแสดง",

    payment:
        "💳 วิธีชำระค่าน้ำ\n\n" +
        "1. เลือกเมนู “ตรวจสอบ / ชำระค่าน้ำ”\n" +
        "2. เลือกบิลที่ต้องการชำระ\n" +
        "3. ตรวจสอบยอดเงินและสแกน QR Code\n" +
        "4. ชำระเงินผ่านแอปธนาคาร\n" +
        "5. กลับมาอัปโหลดรูปหลักฐานการชำระเงิน\n" +
        "6. รอเจ้าหน้าที่ตรวจสอบและยืนยันการชำระเงิน",

    bill:
        "🧾 วิธีตรวจสอบบิลค่าน้ำ\n\n" +
        "1. เปิด Rich Menu ใน LINE\n" +
        "2. เลือก “ตรวจสอบ / ชำระค่าน้ำ”\n" +
        "3. เข้าสู่ระบบหากระบบร้องขอ\n" +
        "4. เลือกบิลที่ต้องการตรวจสอบ\n" +
        "5. ตรวจสอบยอดค่าน้ำ วันครบกำหนด และสถานะการชำระเงิน",


};

// ==========================================
// HELPER: EXTRACT LINK TOKEN FROM MESSAGE
//
// รองรับ:
// LINK ABC1234567
// ABC1234567
// ==========================================

function extractLinkToken(message) {
    if (typeof message !== "string") {
        return null;
    }

    const normalized = message.trim().toUpperCase();

    const match = normalized.match(
        /^(?:LINK\s+)?([A-F0-9]{10})$/
    );

    return match ? match[1] : null;
}

// ==========================================
// HELPER: EXTRACT ADMIN PAIRING TOKEN
// รองรับเฉพาะคำสั่ง PAIR XXXXXXXXXX
// ==========================================

function extractAdminPairingToken(message) {
    if (typeof message !== "string") {
        return null;
    }

    const normalized = message.trim().toUpperCase();

    const match = normalized.match(
        /^PAIR\s+([A-F0-9]{10})$/
    );

    return match ? match[1] : null;
}

// ==========================================
// 1. CREATE LINE LINK TOKEN
//
// POST /api/line/link-token
//
// - ใช้ UserID จาก JWT เท่านั้น
// - จำกัดเฉพาะ Resident
// - Token ใช้ได้ 5 นาที
// - เก็บเฉพาะ SHA-256 Hash
// ==========================================

export async function createLinkToken(req, res) {
    try {
        const userId = req.user?.UserID;

        if (!userId) {
            return res.status(401).json({
                success: false,
                message: "กรุณาเข้าสู่ระบบก่อนใช้งาน"
            });
        }

        const [users] = await pool.execute(
            `SELECT
                UserID,
                CustomerID,
                Role,
                Status,
                LineUserID
             FROM users
             WHERE UserID = ?
             LIMIT 1`,
            [userId]
        );

        if (users.length === 0) {
            return res.status(404).json({
                success: false,
                message: "ไม่พบบัญชีผู้ใช้งาน"
            });
        }

        const user = users[0];

        if (user.Role !== "Resident" || !user.CustomerID) {
            return res.status(403).json({
                success: false,
                message: "ฟังก์ชันนี้สำหรับบัญชีลูกบ้านเท่านั้น"
            });
        }

        if (user.Status !== "Active") {
            return res.status(403).json({
                success: false,
                message: "บัญชีไม่พร้อมใช้งาน"
            });
        }

        if (user.LineUserID) {
            return res.status(409).json({
                success: false,
                code: "LINE_ALREADY_LINKED",
                message: "บัญชีนี้เชื่อมต่อ LINE อยู่แล้ว"
            });
        }

        const token = generateLinkToken();
        const tokenHash = hashToken(token);

        const connection = await pool.getConnection();

        try {
            await connection.beginTransaction();

            // ยกเลิกรหัสเก่าที่ยังไม่ได้ใช้งาน
            await connection.execute(
                `UPDATE line_link_tokens
                 SET UsedAt = CURRENT_TIMESTAMP
                 WHERE UserID = ?
                   AND UsedAt IS NULL`,
                [userId]
            );

            // สร้าง Token ใหม่
            await connection.execute(
                `INSERT INTO line_link_tokens (
                    UserID,
                    TokenHash,
                    ExpiresAt
                 )
                 VALUES (
                    ?,
                    ?,
                    DATE_ADD(
                        CURRENT_TIMESTAMP,
                        INTERVAL ? MINUTE
                    )
                 )`,
                [
                    userId,
                    tokenHash,
                    LINK_TOKEN_EXPIRY_MINUTES
                ]
            );

            await connection.commit();

            return res.status(201).json({
                success: true,
                message: "สร้างรหัสเชื่อมต่อ LINE สำเร็จ",
                data: {
                    token,
                    command: `LINK ${token}`,
                    expiresInSeconds: LINK_TOKEN_EXPIRY_MINUTES * 60
                }
            });

        } catch (error) {
            await connection.rollback();
            throw error;

        } finally {
            connection.release();
        }

    } catch (error) {
        console.error(
            "Create LINE Link Token Error:",
            error
        );

        return res.status(500).json({
            success: false,
            message: "ไม่สามารถสร้างรหัสเชื่อมต่อ LINE ได้"
        });
    }
}

// Create Admin LINE Pairing Token
export async function createAdminPairingToken(req, res) {
    const userId = req.user?.UserID;

    if (!userId) {
        return res.status(401).json({
            success: false,
            message: "Unauthorized"
        });
    }

    let connection;

    try {
        connection = await pool.getConnection();
        await connection.beginTransaction();

        const [users] = await connection.execute(
            `SELECT UserID, Role, Status, LineUserID
             FROM users
             WHERE UserID = ?
             FOR UPDATE`,
            [userId]
        );

        if (
            users.length === 0 ||
            users[0].Role !== "Admin" ||
            users[0].Status !== "Active"
        ) {
            await connection.rollback();

            return res.status(403).json({
                success: false,
                message: "Admin account is not active or not authorized"
            });
        }

        if (users[0].LineUserID) {
            await connection.rollback();

            return res.status(409).json({
                success: false,
                message: "This Admin account is already linked to LINE"
            });
        }

        const token = generateAdminPairingToken();
        const tokenHash = hashToken(token);

        // Invalidate previous unused pairing tokens
        await connection.execute(
            `UPDATE admin_line_pairing_tokens
             SET UsedAt = CURRENT_TIMESTAMP
             WHERE UserID = ?
               AND UsedAt IS NULL`,
            [userId]
        );

        await connection.execute(
            `INSERT INTO admin_line_pairing_tokens
                (UserID, TokenHash, ExpiresAt)
             VALUES (?, ?, DATE_ADD(CURRENT_TIMESTAMP, INTERVAL ? MINUTE))`,
            [userId, tokenHash, ADMIN_PAIRING_EXPIRY_MINUTES]
        );

        await connection.commit();

        return res.status(201).json({
            success: true,
            message: "Admin LINE pairing token created",
            pairingCode: token,
            lineCommand: `PAIR ${token}`,
            expiresInSeconds: ADMIN_PAIRING_EXPIRY_MINUTES * 60
        });

    } catch (error) {
        if (connection) {
            await connection.rollback();
        }

        console.error("Create Admin Pairing Token Error:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to create Admin LINE pairing token"
        });

    } finally {
        if (connection) {
            connection.release();
        }
    }
}

// ==========================================
// 2. GET LINE LINK STATUS
//
// GET /api/line/status
// ==========================================

export async function getLineStatus(req, res) {
    try {
        const userId = req.user?.UserID;

        if (!userId) {
            return res.status(401).json({
                success: false,
                message: "กรุณาเข้าสู่ระบบก่อนใช้งาน"
            });
        }

        const [users] = await pool.execute(
            `SELECT
                UserID,
                CustomerID,
                Role,
                Status,
                LineUserID
             FROM users
             WHERE UserID = ?
             LIMIT 1`,
            [userId]
        );

        if (users.length === 0) {
            return res.status(404).json({
                success: false,
                message: "ไม่พบบัญชีผู้ใช้งาน"
            });
        }

        const user = users[0];

        return res.json({
            success: true,
            data: {
                linked: Boolean(user.LineUserID),
                role: user.Role,
                canLink:
                    user.Role === "Resident" &&
                    Boolean(user.CustomerID) &&
                    user.Status === "Active" &&
                    !user.LineUserID
            }
        });

    } catch (error) {
        console.error(
            "Get LINE Status Error:",
            error
        );

        return res.status(500).json({
            success: false,
            message: "ไม่สามารถตรวจสอบสถานะ LINE ได้"
        });
    }
}


// ==========================================
// 3. UNLINK LINE ACCOUNT
//
// DELETE /api/line/unlink
//
// - ลบ LINE User ID จากบัญชีปัจจุบัน
// - ยกเลิก Token ที่ยังไม่ถูกใช้
// ==========================================

export async function unlinkLineAccount(req, res) {
    const connection = await pool.getConnection();

    try {
        const userId = req.user?.UserID;

        if (!userId) {
            return res.status(401).json({
                success: false,
                message: "กรุณาเข้าสู่ระบบก่อนใช้งาน"
            });
        }

        await connection.beginTransaction();

        const [users] = await connection.execute(
            `SELECT
                UserID,
                CustomerID,
                Role,
                LineUserID
             FROM users
             WHERE UserID = ?
             FOR UPDATE`,
            [userId]
        );

        if (users.length === 0) {
            await connection.rollback();

            return res.status(404).json({
                success: false,
                message: "ไม่พบบัญชีผู้ใช้งาน"
            });
        }

        const user = users[0];

        if (user.Role !== "Resident" || !user.CustomerID) {
            await connection.rollback();

            return res.status(403).json({
                success: false,
                message: "ฟังก์ชันนี้สำหรับบัญชีลูกบ้านเท่านั้น"
            });
        }

        if (!user.LineUserID) {
            await connection.rollback();

            return res.status(409).json({
                success: false,
                message: "บัญชีนี้ยังไม่ได้เชื่อมต่อ LINE"
            });
        }

        await connection.execute(
            `UPDATE users
             SET LineUserID = NULL
             WHERE UserID = ?`,
            [userId]
        );

        await connection.execute(
            `UPDATE line_link_tokens
             SET UsedAt = CURRENT_TIMESTAMP
             WHERE UserID = ?
               AND UsedAt IS NULL`,
            [userId]
        );

        await connection.commit();

        return res.json({
            success: true,
            message: "ยกเลิกการเชื่อมต่อ LINE สำเร็จ"
        });

    } catch (error) {
        await connection.rollback();

        console.error(
            "Unlink LINE Account Error:",
            error
        );

        return res.status(500).json({
            success: false,
            message: "ไม่สามารถยกเลิกการเชื่อมต่อ LINE ได้"
        });

    } finally {
        connection.release();
    }
}


// ==========================================
// 4. HANDLE LINE WEBHOOK
//
// POST /api/line/webhook
//
// ต้องใช้ express.raw() ก่อนเรียก Controller
// ==========================================

export async function handleLineWebhook(req, res) {
    try {
        const signature = req.headers["x-line-signature"];

        // ตรวจสอบ Signature ก่อนอ่าน Event
        if (!verifyLineSignature(req.body, signature)) {
            return res.status(401).json({
                success: false,
                message: "Signature verification failed."
            });
        }

        const webhookData = JSON.parse(
            req.body.toString("utf8")
        );

        const events = webhookData.events || [];

        // ตอบรับ LINE ก่อนประมวลผล
        res.status(200).send("OK");

        // ประมวลผล Event หลังจากตอบรับแล้ว
        for (const event of events) {
            try {
                
        // รองรับการกดปุ่มเลือกคู่มือ (Postback)
        if (
            event.type === "postback" &&
            event.source?.type === "user" &&
            event.replyToken
        ) {
            const params = new URLSearchParams(
                event.postback?.data || ""
            );

            if (params.get("action") === "guide") {
                const topic = params.get("topic");

                await replyLineMessage(
                    event.replyToken,
                    GUIDE_CONTENT[topic] ||
                    "ไม่พบคู่มือหัวข้อนี้ กรุณาเลือกคู่มือใหม่อีกครั้งครับ"
                );
            }

            continue;
        }

                if (
                    event.type !== "message" ||
                    event.message?.type !== "text" ||
                    event.source?.type !== "user" ||
                    !event.source?.userId ||
                    !event.replyToken
                ) {
                    continue;
                }

                const lineUserId = event.source.userId;
                const messageText = event.message.text || "";

                const normalizedText = messageText.trim();
                if (
                    ["คู่มือ", "คู่มือการใช้งาน", "วิธีใช้งาน"]
                        .includes(normalizedText)
                ) {
                    await replyLineMessage(
                        event.replyToken,
                        buildGuideMenu()
                    );
                    continue;
                }
                
                // ตรวจสอบ Admin Pairing ก่อน
                const adminToken = extractAdminPairingToken(messageText);

                if (adminToken) {
                    await processAdminPairingToken(
                        adminToken,
                        lineUserId,
                        event.replyToken
                    );

                    continue;
                }
                // ตรวจสอบ Resident Link Token
                const token = extractLinkToken(messageText);

                if (!token) {
                    // ข้อความทั่วไปให้ LINE OA Manager จัดการ Auto Reply
                    continue;
                }

                await processLineLinkToken(
                    token,
                    lineUserId,
                    event.replyToken
                );

            } catch (eventError) {
                console.error(
                    "LINE Event Processing Error:",
                    eventError
                );
            }
        }

    } catch (error) {
        console.error(
            "LINE Webhook Processing Error:",
            error
        );

        if (!res.headersSent) {
            return res.status(400).json({
                success: false,
                message: "Invalid webhook payload."
            });
        }
    }
}


// ==========================================
// HELPER: PROCESS LINK TOKEN
//
// ใช้ Transaction และ SELECT FOR UPDATE
// ป้องกันการใช้ Token ซ้ำ
// ==========================================

async function processLineLinkToken(
    token,
    lineUserId,
    replyToken
) {
    const connection = await pool.getConnection();

    let replyMessage = "";

    try {
        await connection.beginTransaction();

        const tokenHash = hashToken(token);

        // ล็อก Token เพื่อป้องกันการใช้พร้อมกัน
        const [tokens] = await connection.execute(
            `SELECT
                TokenID,
                UserID
             FROM line_link_tokens
             WHERE TokenHash = ?
               AND UsedAt IS NULL
               AND ExpiresAt > CURRENT_TIMESTAMP
             LIMIT 1
             FOR UPDATE`,
            [tokenHash]
        );

        if (tokens.length === 0) {
            await connection.rollback();

            replyMessage =
                "รหัสเชื่อมต่อไม่ถูกต้อง หมดอายุ หรือถูกใช้งานแล้ว\nกรุณาสร้างรหัสใหม่จากเว็บไซต์";

            await replyLineMessage(
                replyToken,
                replyMessage
            );

            return;
        }

        const linkToken = tokens[0];

        // ล็อกบัญชีผู้ใช้
        const [users] = await connection.execute(
            `SELECT
                UserID,
                CustomerID,
                Role,
                Status,
                LineUserID
             FROM users
             WHERE UserID = ?
             LIMIT 1
             FOR UPDATE`,
            [linkToken.UserID]
        );

        if (users.length === 0) {
            await connection.rollback();

            await replyLineMessage(
                replyToken,
                "ไม่พบบัญชีลูกบ้าน กรุณาติดต่อผู้ดูแลระบบ"
            );

            return;
        }

        const user = users[0];

        // ต้องเป็น Resident ที่ Active เท่านั้น
        if (
            user.Role !== "Resident" ||
            !user.CustomerID ||
            user.Status !== "Active"
        ) {
            await connection.rollback();

            await replyLineMessage(
                replyToken,
                "บัญชีนี้ไม่สามารถเชื่อมต่อ LINE ได้"
            );

            return;
        }

        // ห้ามเปลี่ยน LINE ที่ผูกอยู่แล้วโดยอัตโนมัติ
        if (user.LineUserID) {

            if (user.LineUserID === lineUserId) {
                await connection.execute(
                    `UPDATE line_link_tokens
                     SET UsedAt = CURRENT_TIMESTAMP
                     WHERE TokenID = ?`,
                    [linkToken.TokenID]
                );

                await connection.commit();

                await replyLineMessage(
                    replyToken,
                    "LINE บัญชีนี้เชื่อมต่อกับเว็บไซต์อยู่แล้วครับ 💧"
                );

                return;
            }

            await connection.rollback();

            await replyLineMessage(
                replyToken,
                "บัญชีลูกบ้านนี้เชื่อมต่อ LINE อื่นอยู่แล้ว กรุณายกเลิกการเชื่อมต่อเดิมก่อน"
            );

            return;
        }

        // ตรวจสอบว่า LINE User ID นี้ผูกกับบัญชีอื่นหรือไม่
        const [existingLinks] = await connection.execute(
            `SELECT UserID
             FROM users
             WHERE LineUserID = ?
             LIMIT 1`,
            [lineUserId]
        );

        if (existingLinks.length > 0) {
            await connection.rollback();

            await replyLineMessage(
                replyToken,
                "LINE บัญชีนี้เชื่อมต่อกับบัญชีลูกบ้านอื่นอยู่แล้ว"
            );

            return;
        }

        // ผูก LINE User ID กับบัญชีลูกบ้าน
        await connection.execute(
            `UPDATE users
             SET LineUserID = ?
             WHERE UserID = ?
               AND LineUserID IS NULL`,
            [
                lineUserId,
                linkToken.UserID
            ]
        );

        // ใช้ Token ให้หมดสิทธิ์
        await connection.execute(
            `UPDATE line_link_tokens
             SET UsedAt = CURRENT_TIMESTAMP
             WHERE TokenID = ?
               AND UsedAt IS NULL`,
            [linkToken.TokenID]
        );

        await connection.commit();

        replyMessage =
            "🎉 เชื่อมต่อ LINE กับบัญชีลูกบ้านสำเร็จแล้ว!\n\nต่อไปคุณจะได้รับการแจ้งเตือนเกี่ยวกับบิลค่าน้ำและสถานะการชำระเงินผ่าน LINE OA";

    } catch (error) {
        await connection.rollback();

        console.error(
            "Process LINE Link Token Error:",
            error
        );

        replyMessage =
            "เกิดข้อผิดพลาดในการเชื่อมต่อบัญชี กรุณาลองใหม่อีกครั้ง";

    } finally {
        connection.release();
    }

    await replyLineMessage(
        replyToken,
        replyMessage
    );
}


// ==========================================
// HELPER: PROCESS ADMIN PAIRING TOKEN
// ใช้ Transaction และ SELECT FOR UPDATE
// ==========================================

async function processAdminPairingToken(
    token,
    lineUserId,
    replyToken
) {
    const connection = await pool.getConnection();

    let replyMessage = "";

    try {
        await connection.beginTransaction();

        const tokenHash = hashToken(token);

        // ค้นหาและล็อก Pairing Token
        const [tokens] = await connection.execute(
            `SELECT
                PairingID,
                UserID
             FROM admin_line_pairing_tokens
             WHERE TokenHash = ?
               AND UsedAt IS NULL
               AND ExpiresAt > CURRENT_TIMESTAMP
             LIMIT 1
             FOR UPDATE`,
            [tokenHash]
        );

        if (tokens.length === 0) {
            await connection.rollback();

            replyMessage =
                "รหัสเชื่อมต่อ Admin ไม่ถูกต้อง หมดอายุ หรือถูกใช้งานแล้ว\nกรุณาสร้าง Pairing Code ใหม่จากเว็บไซต์";

        } else {
            const pairingToken = tokens[0];

            // ล็อกบัญชี Admin
            const [users] = await connection.execute(
                `SELECT
                    UserID,
                    Role,
                    Status,
                    LineUserID
                 FROM users
                 WHERE UserID = ?
                 LIMIT 1
                 FOR UPDATE`,
                [pairingToken.UserID]
            );

            if (
                users.length === 0 ||
                users[0].Role !== "Admin" ||
                users[0].Status !== "Active"
            ) {
                await connection.rollback();

                replyMessage =
                    "บัญชี Admin ไม่ถูกต้องหรือไม่ได้เปิดใช้งาน กรุณาติดต่อผู้ดูแลระบบ";

            } else {
                const admin = users[0];

                // ป้องกันการเปลี่ยน LINE ที่ผูกอยู่แล้ว
                if (admin.LineUserID) {
                    await connection.rollback();

                    replyMessage =
                        "บัญชี Admin นี้เชื่อมต่อ LINE อยู่แล้ว กรุณาติดต่อผู้ดูแลระบบ";

                } else {
                    // ตรวจสอบว่า LINE User ID นี้ถูกใช้กับบัญชีอื่นหรือไม่
                    const [existingLinks] = await connection.execute(
                        `SELECT UserID
                         FROM users
                         WHERE LineUserID = ?
                         LIMIT 1`,
                        [lineUserId]
                    );

                    if (existingLinks.length > 0) {
                        await connection.rollback();

                        replyMessage =
                            "LINE บัญชีนี้เชื่อมต่อกับบัญชีอื่นอยู่แล้ว";

                    } else {
                        // ผูก LINE User ID เข้ากับ Admin
                        await connection.execute(
                            `UPDATE users
                             SET LineUserID = ?
                             WHERE UserID = ?
                               AND Role = 'Admin'
                               AND Status = 'Active'
                               AND LineUserID IS NULL`,
                            [
                                lineUserId,
                                pairingToken.UserID
                            ]
                        );

                        // ทำเครื่องหมายว่า Token ถูกใช้งานแล้ว
                        await connection.execute(
                            `UPDATE admin_line_pairing_tokens
                             SET UsedAt = CURRENT_TIMESTAMP
                             WHERE PairingID = ?
                               AND UsedAt IS NULL`,
                            [pairingToken.PairingID]
                        );

                        await connection.commit();

                        replyMessage =
                            "🎉 เชื่อมต่อ LINE กับบัญชีผู้ดูแลระบบสำเร็จแล้ว!\n\nคุณจะได้รับการแจ้งเตือนจากระบบค่าน้ำผ่าน LINE OA";
                    }
                }
            }
        }

    } catch (error) {
        await connection.rollback();

        console.error(
            "Process Admin Pairing Token Error:",
            error
        );

        replyMessage =
            "เกิดข้อผิดพลาดในการเชื่อมต่อบัญชี Admin กรุณาลองใหม่อีกครั้ง";

    } finally {
        connection.release();
    }

    await replyLineMessage(
        replyToken,
        replyMessage
    );
}
