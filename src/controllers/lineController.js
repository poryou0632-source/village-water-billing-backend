
import crypto from "node:crypto";
import { pool } from "../config/db.js";

// ==========================================
// CONSTANTS
// ==========================================

const LINK_TOKEN_EXPIRY_MINUTES = 5;
const LINK_TOKEN_LENGTH = 10;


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
                    messages: [
                        {
                            type: "text",
                            text: message
                        }
                    ]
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

                const token = extractLinkToken(messageText);

                if (!token) {
                    await replyLineMessage(
                        event.replyToken,
                        "ยินดีต้อนรับสู่ระบบจัดการค่าน้ำหมู่บ้านโสกเดื่อ 💧\n\nหากต้องการเชื่อมบัญชีลูกบ้าน กรุณาส่งรหัสในรูปแบบ:\nLINK XXXXXXXXXX\n\nรหัสสามารถสร้างได้จากเว็บไซต์หลังเข้าสู่ระบบ"
                    );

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
