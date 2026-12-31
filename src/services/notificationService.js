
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
// แจ้งเตือนลูกบ้านเมื่อมีการปรับยอดบิล
// ==========================================

export async function notifyBillChange(logId) {
    let claimed = false;
    const id = Number(logId);

    try {
        // 1. ตรวจสอบ LogID
        if (!Number.isInteger(id) || id <= 0) {
            throw new Error("LogID ไม่ถูกต้อง");
        }

        // 2. จองรายการแจ้งเตือน
        // Pending = ส่งครั้งแรก
        // Failed = Retry
        // Processing เกิน 10 นาที = กู้คืนรายการที่ค้าง
        // RetryCount สูงสุด 3 ครั้ง

        const [claimResult] = await pool.execute(
            `
            UPDATE bill_change_logs
            SET
                RetryCount = RetryCount +
                    CASE
                        WHEN NotificationStatus IN ('Failed', 'Processing')
                        THEN 1
                        ELSE 0
                    END,
                NotificationStatus = 'Processing',
                ProcessingAt = NOW()
            WHERE LogID = ?
              AND (
                    NotificationStatus = 'Pending'

                    OR (
                        NotificationStatus = 'Failed'
                        AND RetryCount < 3
                    )

                    OR (
                        NotificationStatus = 'Processing'
                        AND ProcessingAt < NOW() - INTERVAL 10 MINUTE
                        AND RetryCount < 3
                    )
              )
            `,
            [id]
        );

        if (claimResult.affectedRows !== 1) {
            return {
                success: false,
                status: "Skipped",
                reason: "รายการไม่พร้อมส่ง ถูกประมวลผลแล้ว หรือ Retry ครบกำหนด"
            };
        }

        claimed = true;

        // 3. ดึงรายละเอียดรายการปรับยอด
        const [logs] = await pool.execute(
            `
            SELECT
                l.LogID,
                l.BillID,
                l.BillingMonth,
                l.OldUsageUnit,
                l.NewUsageUnit,
                l.OldAmount,
                l.NewAmount,

                DATE_FORMAT(
                    l.BillingMonth,
                    '%Y-%m'
                ) AS BillingMonthLabel,

                b.CustomerID,
                c.CustomerName,
                c.CustomerCode

            FROM bill_change_logs l

            INNER JOIN bills b
                ON b.BillID = l.BillID

            INNER JOIN customers c
                ON c.CustomerID = b.CustomerID

            WHERE l.LogID = ?
              AND l.NotificationStatus = 'Processing'

            LIMIT 1
            `,
            [id]
        );

        if (logs.length === 0) {
            throw new Error(
                `ไม่พบข้อมูลรายการปรับยอด LogID ${id}`
            );
        }

        const log = logs[0];

        // 4. สร้างข้อความแจ้งเตือน
        const monthParts = String(
            log.BillingMonthLabel
        ).split("-");

        const thaiMonths = [
            "มกราคม", "กุมภาพันธ์", "มีนาคม",
            "เมษายน", "พฤษภาคม", "มิถุนายน",
            "กรกฎาคม", "สิงหาคม", "กันยายน",
            "ตุลาคม", "พฤศจิกายน", "ธันวาคม"
        ];

        const monthIndex = Number(monthParts[1]) - 1;

        if (
            monthParts.length !== 2 ||
            monthIndex < 0 ||
            monthIndex > 11
        ) {
            throw new Error("รูปแบบ BillingMonth ไม่ถูกต้อง");
        }

        const thaiMonth =
            `${thaiMonths[monthIndex]} ${Number(monthParts[0]) + 543}`;

        const message =
            "📢 แจ้งปรับปรุงยอดค่าน้ำประปา\n\n" +
            `เรียน คุณ${log.CustomerName}\n\n` +
            "ระบบได้ปรับปรุงข้อมูลการใช้น้ำและยอดเรียกเก็บของท่านแล้ว\n\n" +
            `📅 รอบบิล: ${thaiMonth}\n\n` +
            "รายละเอียดการเปลี่ยนแปลง\n" +
            `• ปริมาณน้ำเดิม: ${Number(log.OldUsageUnit).toFixed(3)} หน่วย\n` +
            `• ปริมาณน้ำใหม่: ${Number(log.NewUsageUnit).toFixed(3)} หน่วย\n` +
            `• ยอดเงินเดิม: ${Number(log.OldAmount).toFixed(2)} บาท\n` +
            `• ยอดเงินใหม่: ${Number(log.NewAmount).toFixed(2)} บาท\n\n` +
            "กรุณาตรวจสอบรายละเอียดใบแจ้งหนี้ผ่านระบบประปาบ้านโสกเดื่อค่ะ";

        // 5. ส่ง LINE ให้ลูกบ้าน
        const result = await notifyResident({
            customerId: log.CustomerID,
            notificationType: "BILL_AMOUNT_UPDATED",
            message
        });

        // 6. กำหนดสถานะหลังส่ง
        let finalStatus;

        if (result.status === "Sent") {
            finalStatus = "Sent";
        } else if (result.status === "Skipped") {
            finalStatus = "NotRequired";
        } else {
            finalStatus = "Failed";
        }

        await pool.execute(
            `
            UPDATE bill_change_logs
            SET
                NotificationStatus = ?,
                NotificationSentAt =
                    CASE
                        WHEN ? = 'Sent' THEN NOW()
                        ELSE NULL
                    END,
                ProcessingAt = NULL
            WHERE LogID = ?
              AND NotificationStatus = 'Processing'
            `,
            [
                finalStatus,
                finalStatus,
                id
            ]
        );

        return {
            success: result.status === "Sent",
            status: finalStatus,
            logId: id,
            notificationId: result.notificationId || null,
            error: result.error || result.reason || null
        };

    } catch (error) {
        console.error(
            `[BILL CHANGE NOTIFICATION] LogID ${id}:`,
            error.message
        );

        // 7. บันทึก Failed หากจองรายการไว้แล้ว
        if (claimed) {
            try {
                await pool.execute(
                    `
                    UPDATE bill_change_logs
                    SET
                        NotificationStatus = 'Failed',
                        ProcessingAt = NULL
                    WHERE LogID = ?
                      AND NotificationStatus = 'Processing'
                    `,
                    [id]
                );
            } catch (updateError) {
                console.error(
                    "[BILL CHANGE NOTIFICATION] Status update failed:",
                    updateError.message
                );
            }
        }

        return {
            success: false,
            status: "Failed",
            logId: id,
            error: error.message
        };
    }
}

// ==========================================
// แจ้งเตือนลูกบ้านเมื่อมีการออกบิลใหม่
// ==========================================

export async function notifyNewBill(billId) {
    let claimed = false;
    const id = Number(billId);

    try {
        if (!Number.isInteger(id) || id <= 0) {
            throw new Error("BillID ไม่ถูกต้อง");
        }

        // จองคิว: ส่งครั้งแรก, Retry และกู้คืนรายการ Processing ที่ค้าง
        const [claimResult] = await pool.execute(
            `
            UPDATE bill_notification_logs
            SET
                RetryCount = RetryCount +
                    CASE
                        WHEN NotificationStatus IN ('Failed', 'Processing')
                        THEN 1
                        ELSE 0
                    END,
                NotificationStatus = 'Processing',
                ProcessingAt = NOW()
            WHERE BillID = ?
              AND (
                    NotificationStatus = 'Pending'
                    OR (
                        NotificationStatus = 'Failed'
                        AND RetryCount < 3
                    )
                    OR (
                        NotificationStatus = 'Processing'
                        AND (
                            ProcessingAt IS NULL
                            OR ProcessingAt < NOW() - INTERVAL 10 MINUTE
                        )
                        AND RetryCount < 3
                    )
              )
            `,
            [id]
        );

        if (claimResult.affectedRows !== 1) {
            return {
                success: false,
                status: "Skipped",
                billId: id,
                reason: "รายการไม่พร้อมส่ง ถูกประมวลผลแล้ว หรือ Retry ครบกำหนด"
            };
        }

        claimed = true;

        // ดึงข้อมูลบิลและ PublicToken สำหรับสร้างลิงก์
        const [rows] = await pool.execute(
            `
            SELECT
                b.BillID,
                b.CustomerID,
                b.Amount,
                b.Status,
                b.DueDate,
                b.PublicToken,
                DATE_FORMAT(b.BillingMonth, '%Y-%m') AS BillingMonthLabel,
                DATE_FORMAT(b.DueDate, '%d/%m/%Y') AS DueDateLabel,
                CONCAT(
                    'WTR',
                    DATE_FORMAT(b.BillingMonth, '%y%m'),
                    '-',
                    b.BillID
                ) AS ReferenceNo,
                c.CustomerName
            FROM bills b
            INNER JOIN customers c
                ON c.CustomerID = b.CustomerID
            WHERE b.BillID = ?
              AND EXISTS (
                    SELECT 1
                    FROM bill_notification_logs q
                    WHERE q.BillID = b.BillID
                      AND q.NotificationStatus = 'Processing'
              )
            LIMIT 1
            `,
            [id]
        );

        if (rows.length === 0) {
            throw new Error(`ไม่พบข้อมูลบิล ${id} หรือคิวไม่ได้อยู่ในสถานะ Processing`);
        }

        const bill = rows[0];

        // บิล NoCharge ไม่ต้องแจ้งเตือนเรียกเก็บเงิน
        if (bill.Status === "NoCharge" || Number(bill.Amount) === 0) {
            await pool.execute(
                `
                UPDATE bill_notification_logs
                SET
                    NotificationStatus = 'NotRequired',
                    ProcessingAt = NULL,
                    NotificationSentAt = NULL,
                    LastError = NULL
                WHERE BillID = ?
                AND NotificationStatus = 'Processing'
                `,
                [id]
            );

            console.log(
                `[NEW BILL NOTIFICATION] BillID ${id}: NoCharge, notification not required`
            );

            return {
                success: true,
                status: "NotRequired",
                billId: id,
                reason: "บิลยอด 0 บาท ไม่ต้องแจ้งเตือนเรียกเก็บเงิน"
            };
        }

        if (!bill.PublicToken) {
            throw new Error(`บิล ${id} ไม่มี PublicToken`);
        }

        const frontendUrl = process.env.FRONTEND_PUBLIC_URL?.trim();

        if (!frontendUrl) {
            throw new Error("ไม่พบ FRONTEND_PUBLIC_URL ใน Backend .env");
        }

        const billUrl = new URL(frontendUrl);

        if (!["http:", "https:"].includes(billUrl.protocol)) {
            throw new Error("FRONTEND_PUBLIC_URL ต้องเป็น HTTP หรือ HTTPS");
        }

        billUrl.searchParams.set("page", "public-bill");
        billUrl.searchParams.set("token", bill.PublicToken);

        const monthParts = String(bill.BillingMonthLabel).split("-");
        const thaiMonths = [
            "มกราคม", "กุมภาพันธ์", "มีนาคม",
            "เมษายน", "พฤษภาคม", "มิถุนายน",
            "กรกฎาคม", "สิงหาคม", "กันยายน",
            "ตุลาคม", "พฤศจิกายน", "ธันวาคม"
        ];

        const monthIndex = Number(monthParts[1]) - 1;

        if (
            monthParts.length !== 2 ||
            monthIndex < 0 ||
            monthIndex > 11
        ) {
            throw new Error("รูปแบบ BillingMonth ไม่ถูกต้อง");
        }

        const thaiMonth =
            `${thaiMonths[monthIndex]} ${Number(monthParts[0]) + 543}`;

        let dueDateText = "-";

        if (bill.DueDateLabel) {
            const [day, month, year] = String(bill.DueDateLabel).split("/");
            dueDateText = `${day}/${month}/${Number(year) + 543}`;
        }

        const message =
            "💧 แจ้งใบแจ้งค่าน้ำประปา\n\n" +
            `เรียน คุณ${bill.CustomerName}\n\n` +
            "ระบบได้ออกใบแจ้งค่าน้ำประปารอบใหม่เรียบร้อยแล้ว\n\n" +
            `📄 เลขที่ใบแจ้งหนี้: ${bill.ReferenceNo}\n` +
            `📅 รอบบิล: ${thaiMonth}\n` +
            `💰 ยอดชำระ: ${Number(bill.Amount).toFixed(2)} บาท\n` +
            `⏰ วันครบกำหนดชำระ: ${dueDateText}\n\n` +
            "ตรวจสอบรายละเอียดใบแจ้งหนี้ได้ที่ลิงก์นี้\n" +
            billUrl.toString() +
            "\n\nระบบประปาบ้านโสกเดื่อ";

        const result = await notifyResident({
            customerId: bill.CustomerID,
            notificationType: "NEW_WATER_BILL",
            message
        });

        let finalStatus;

        if (result.status === "Sent") {
            finalStatus = "Sent";
        } else if (result.status === "Skipped") {
            finalStatus = "NotRequired";
        } else {
            finalStatus = "Failed";
        }

        await pool.execute(
            `
            UPDATE bill_notification_logs
            SET
                NotificationStatus = ?,
                NotificationSentAt =
                    CASE
                        WHEN ? = 'Sent' THEN NOW()
                        ELSE NULL
                    END,
                ProcessingAt = NULL,
                LastError = ?
            WHERE BillID = ?
              AND NotificationStatus = 'Processing'
            `,
            [
                finalStatus,
                finalStatus,
                finalStatus === "Failed"
                    ? (result.error || result.reason || "ส่ง LINE ไม่สำเร็จ").slice(0, 2000)
                    : null,
                id
            ]
        );

        return {
            success: result.status === "Sent",
            status: finalStatus,
            billId: id,
            notificationId: result.notificationId || null,
            error: result.error || result.reason || null
        };

    } catch (error) {
        console.error(
            `[NEW BILL NOTIFICATION] BillID ${id}:`,
            error.message
        );

        if (claimed) {
            try {
                await pool.execute(
                    `
                    UPDATE bill_notification_logs
                    SET
                        NotificationStatus = 'Failed',
                        ProcessingAt = NULL,
                        LastError = ?
                    WHERE BillID = ?
                      AND NotificationStatus = 'Processing'
                    `,
                    [String(error.message).slice(0, 2000), id]
                );
            } catch (updateError) {
                console.error(
                    "[NEW BILL NOTIFICATION] Status update failed:",
                    updateError.message
                );
            }
        }

        return {
            success: false,
            status: "Failed",
            billId: id,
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
