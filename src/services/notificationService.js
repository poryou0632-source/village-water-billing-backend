
// src/services/notificationService.js

import { pool } from '../config/db.js';

// ==========================================
// LINE Messaging API
// ==========================================

/**
 * ส่ง LINE Push Message
 */
async function sendLineMessage(lineUserId, message) {
    const accessToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;

    if (!accessToken) {
        throw new Error(
            'LINE_CHANNEL_ACCESS_TOKEN is not configured'
        );
    }

    if (!lineUserId) {
        throw new Error('LINE User ID is required');
    }

    if (!message || typeof message !== 'string') {
        throw new Error('Message must be a non-empty string');
    }

    if (message.length > 5000) {
        throw new Error('LINE message exceeds 5000 characters');
    }

    const response = await fetch(
        'https://api.line.me/v2/bot/message/push',
        {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${accessToken}`
            },
            body: JSON.stringify({
                to: lineUserId,
                messages: [
                    {
                        type: 'text',
                        text: message
                    }
                ]
            })
        }
    );

    if (!response.ok) {
        const errorText = await response.text();

        throw new Error(
            `LINE API error (${response.status}): ${errorText}`
        );
    }

    return true;
}


// ==========================================
// บันทึกประวัติการแจ้งเตือน
// ==========================================

async function createNotification({
    customerId = null,
    userId = null,
    notificationType,
    message,
    status = 'Pending'
}) {
    const [result] = await pool.execute(
        `INSERT INTO notifications
            (
                CustomerID,
                UserID,
                NotificationType,
                Channel,
                Message,
                Status
            )
         VALUES (?, ?, ?, 'LINE', ?, ?)`,
        [
            customerId,
            userId,
            notificationType,
            message,
            status
        ]
    );

    return result.insertId;
}


// ==========================================
// อัปเดตสถานะการแจ้งเตือน
// ==========================================

async function updateNotificationStatus(
    notificationId,
    status,
    errorMessage = null
) {
    if (status === 'Sent') {
        await pool.execute(
            `UPDATE notifications
             SET Status = 'Sent',
                 SentAt = NOW(),
                 ErrorMessage = NULL
             WHERE NotificationID = ?`,
            [notificationId]
        );

        return;
    }

    await pool.execute(
        `UPDATE notifications
         SET Status = ?,
             ErrorMessage = ?
         WHERE NotificationID = ?`,
        [
            status,
            errorMessage
                ? String(errorMessage).slice(0, 2000)
                : null,
            notificationId
        ]
    );
}


// ==========================================
// ส่ง LINE พร้อมบันทึกประวัติ
// ==========================================

async function sendAndRecord({
    customerId = null,
    userId = null,
    lineUserId,
    notificationType,
    message
}) {
    let notificationId = null;

    try {
        // ตรวจสอบ LINE User ID
        if (!lineUserId) {
            notificationId = await createNotification({
                customerId,
                userId,
                notificationType,
                message,
                status: 'Skipped'
            });

            return {
                success: false,
                status: 'Skipped',
                notificationId,
                reason: 'LINE User ID is missing'
            };
        }

        // บันทึกสถานะ Pending
        notificationId = await createNotification({
            customerId,
            userId,
            notificationType,
            message,
            status: 'Pending'
        });

        // ส่งข้อความ LINE
        await sendLineMessage(lineUserId, message);

        // บันทึกว่าส่งสำเร็จ
        await updateNotificationStatus(
            notificationId,
            'Sent'
        );

        console.log(
            `[LINE NOTIFICATION] Sent: ${notificationType}, ID: ${notificationId}`
        );

        return {
            success: true,
            status: 'Sent',
            notificationId
        };

    } catch (error) {
        console.error(
            '[LINE NOTIFICATION] Send failed:',
            error.message
        );

        // บันทึก Failed
        if (notificationId !== null) {
            try {
                await updateNotificationStatus(
                    notificationId,
                    'Failed',
                    error.message
                );
            } catch (updateError) {
                console.error(
                    '[LINE NOTIFICATION] Failed to update status:',
                    updateError.message
                );
            }
        }

        return {
            success: false,
            status: 'Failed',
            notificationId,
            error: error.message
        };
    }
}


// ==========================================
// แจ้งเตือนลูกบ้านตาม CustomerID
// ==========================================

export async function notifyResident({
    customerId,
    notificationType,
    message
}) {
    try {
        if (!customerId) {
            throw new Error('CustomerID is required');
        }

        // ค้นหาบัญชี Resident ที่ Active
        const [users] = await pool.execute(
            `SELECT
                UserID,
                CustomerID,
                LineUserID
             FROM users
             WHERE CustomerID = ?
               AND Role = 'Resident'
               AND Status = 'Active'
             LIMIT 1`,
            [customerId]
        );

        // ไม่พบบัญชีลูกบ้าน
        if (users.length === 0) {
            return await sendAndRecord({
                customerId,
                notificationType,
                message,
                lineUserId: null
            });
        }

        const user = users[0];

        return await sendAndRecord({
            customerId,
            userId: user.UserID,
            lineUserId: user.LineUserID,
            notificationType,
            message
        });

    } catch (error) {
        console.error(
            '[LINE NOTIFICATION] Resident notification error:',
            error.message
        );

        return {
            success: false,
            status: 'Failed',
            error: error.message
        };
    }
}


// ==========================================
// แจ้งเตือน Admin ทุกคนที่เชื่อม LINE แล้ว
// ==========================================

export async function notifyAdmins({
    notificationType,
    message
}) {
    try {
        // ค้นหา Admin ที่ Active และเชื่อม LINE แล้ว
        const [admins] = await pool.execute(
            `SELECT
                UserID,
                Username,
                LineUserID
             FROM users
             WHERE Role = 'Admin'
               AND Status = 'Active'
               AND LineUserID IS NOT NULL
               AND LineUserID <> ''`
        );

        if (admins.length === 0) {
            console.log(
                '[LINE NOTIFICATION] No linked Admin accounts found'
            );

            return [];
        }

        // ส่งข้อความให้ Admin ทุกคน
        const results = await Promise.all(
            admins.map(async (admin) => {
                const result = await sendAndRecord({
                    userId: admin.UserID,
                    lineUserId: admin.LineUserID,
                    notificationType,
                    message
                });

                return {
                    userId: admin.UserID,
                    status: result.status,
                    notificationId: result.notificationId,
                    error: result.error
                };
            })
        );

        return results;

    } catch (error) {
        console.error(
            '[LINE NOTIFICATION] Admin notification error:',
            error.message
        );

        return [
            {
                status: 'Failed',
                error: error.message
            }
        ];
    }
}


// ==========================================
// ส่ง LINE ไปยัง LINE User ID โดยตรง
// ใช้สำหรับผู้สมัครที่ยังไม่มีบัญชี Resident
// ==========================================

export async function notifyLineUser({
    customerId = null,
    userId = null,
    lineUserId,
    notificationType,
    message
}) {
    return await sendAndRecord({
        customerId,
        userId,
        lineUserId,
        notificationType,
        message
    });
}


/**
 * ทดสอบส่ง LINE ไปยัง Admin ทุกคน
 * ใช้สำหรับตรวจสอบการเชื่อมต่อ LINE Messaging API
 */
export async function testAdminLineNotification() {
    return await notifyAdmins({
        notificationType: 'SYSTEM_TEST',
        message:
            '🔔 ทดสอบระบบแจ้งเตือน LINE OA\n\n' +
            'ระบบประปาบ้านโสกเดื่อสามารถส่งข้อความแจ้งเตือนได้แล้วค่ะ\n\n' +
            'ข้อความนี้เป็นข้อความทดสอบจากระบบ'
    });
}
