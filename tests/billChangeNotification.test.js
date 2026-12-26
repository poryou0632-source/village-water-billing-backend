
import test from "node:test";
import assert from "node:assert/strict";

import { pool } from "../src/config/db.js";
import { notifyBillChange } from "../src/services/notificationService.js";

// ==========================================
// CONSTANTS
// ==========================================

const MOCK_LOG_ID = 1001;
const MOCK_NOTIFICATION_ID = 70001;

// ==========================================
// MOCK DATABASE
// ==========================================

function createMockDatabase({
    userExists = true,
    lineUserId = "U_TEST_USER",
    claimSuccess = true
} = {}) {
    const calls = [];

    // จำลองสถานะ Bill Change Log
    let currentLogStatus = "Pending";

    const mockExecute = async (sql, params = []) => {
        const normalizedSQL = sql.replace(/\s+/g, " ").trim();

        calls.push({
            sql: normalizedSQL,
            params
        });

        // ----------------------------------
        // 1. UPDATE bill_change_logs
        // ----------------------------------

        if (
            normalizedSQL.startsWith(
                "UPDATE bill_change_logs"
            )
        ) {
            // จองรายการ Pending -> Processing
            if (
                normalizedSQL.includes(
                    "SET NotificationStatus = 'Processing'"
                )
            ) {
                if (
                    currentLogStatus === "Pending" &&
                    claimSuccess
                ) {
                    currentLogStatus = "Processing";

                    return [
                        { affectedRows: 1 },
                        []
                    ];
                }

                return [
                    { affectedRows: 0 },
                    []
                ];
            }

            // อัปเดตสถานะหลังส่งข้อความ
            if (
                normalizedSQL.includes(
                    "SET NotificationStatus = ?"
                )
            ) {
                currentLogStatus = params[0];

                return [
                    { affectedRows: 1 },
                    []
                ];
            }

            // กรณีเกิด Error และเปลี่ยนเป็น Failed
            if (
                normalizedSQL.includes(
                    "SET NotificationStatus = 'Failed'"
                )
            ) {
                currentLogStatus = "Failed";

                return [
                    { affectedRows: 1 },
                    []
                ];
            }

            throw new Error(
                `Unexpected bill_change_logs UPDATE: ${normalizedSQL}`
            );
        }

        // ----------------------------------
        // 2. SELECT bill_change_logs
        // ----------------------------------

        if (
            normalizedSQL.includes(
                "FROM bill_change_logs l"
            )
        ) {
            if (currentLogStatus !== "Processing") {
                return [[], []];
            }

            return [[
                {
                    LogID: MOCK_LOG_ID,
                    BillID: 5001,
                    BillingMonth: "2026-10-01",
                    BillingMonthLabel: "2026-10",
                    OldUsageUnit: 10,
                    NewUsageUnit: 12,
                    OldAmount: 60,
                    NewAmount: 72,
                    CustomerID: 2001,
                    CustomerName: "ทดสอบลูกบ้าน",
                    CustomerCode: "S001"
                }
            ], []];
        }

        // ----------------------------------
        // 3. SELECT users
        // ----------------------------------

        if (
            normalizedSQL.includes("FROM users")
        ) {
            if (!userExists) {
                return [[], []];
            }

            return [[
                {
                    UserID: 3001,
                    CustomerID: 2001,
                    LineUserID: lineUserId
                }
            ], []];
        }

        // ----------------------------------
        // 4. INSERT notifications
        // ----------------------------------

        if (
            normalizedSQL.startsWith(
                "INSERT INTO notifications"
            )
        ) {
            return [
                {
                    insertId: MOCK_NOTIFICATION_ID
                },
                []
            ];
        }

        // ----------------------------------
        // 5. UPDATE notifications
        // ----------------------------------

        if (
            normalizedSQL.startsWith(
                "UPDATE notifications"
            )
        ) {
            return [
                { affectedRows: 1 },
                []
            ];
        }

        throw new Error(
            `Unexpected SQL: ${normalizedSQL}`
        );
    };

    return {
        calls,
        mockExecute,
        getLogStatus: () => currentLogStatus
    };
}

// ==========================================
// MOCK SETUP
// ==========================================

function setupMocks(t, {
    userExists = true,
    lineUserId = "U_TEST_USER",
    claimSuccess = true,
    lineResponse = {
        ok: true,
        status: 200,
        text: async () => ""
    }
} = {}) {
    const database = createMockDatabase({
        userExists,
        lineUserId,
        claimSuccess
    });

    // Mock Database
    t.mock.method(
        pool,
        "execute",
        database.mockExecute
    );

    // ตั้งค่า Token จำลอง
    const previousToken =
        process.env.LINE_CHANNEL_ACCESS_TOKEN;

    process.env.LINE_CHANNEL_ACCESS_TOKEN =
        "MOCK_LINE_CHANNEL_ACCESS_TOKEN";

    t.after(() => {
        if (previousToken === undefined) {
            delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
        } else {
            process.env.LINE_CHANNEL_ACCESS_TOKEN =
                previousToken;
        }
    });

    // Mock LINE Messaging API
    let fetchCalls = 0;
    const fetchRequests = [];

    t.mock.method(
        globalThis,
        "fetch",
        async (url, options) => {
            fetchCalls++;

            fetchRequests.push({
                url,
                options
            });

            return lineResponse;
        }
    );

    return {
        ...database,

        getFetchCalls: () => fetchCalls,

        fetchRequests
    };
}

// ==========================================
// TEST 1
// ส่ง LINE สำเร็จ
// ต้องเปลี่ยนสถานะเป็น Sent
// ==========================================

test(
    "Bill change notification must be marked Sent after successful LINE delivery",
    async (t) => {
        const mock = setupMocks(t);

        const result = await notifyBillChange(
            MOCK_LOG_ID
        );

        assert.equal(result.success, true);
        assert.equal(result.status, "Sent");

        assert.equal(
            result.logId,
            MOCK_LOG_ID
        );

        assert.equal(
            result.notificationId,
            MOCK_NOTIFICATION_ID
        );

        assert.equal(
            mock.getFetchCalls(),
            1
        );

        assert.equal(
            mock.getLogStatus(),
            "Sent"
        );

        // ต้องจองรายการเป็น Processing
        assert.ok(
            mock.calls.some(
                call =>
                    call.sql.includes(
                        "SET NotificationStatus = 'Processing'"
                    )
            )
        );

        // ต้องสร้างประวัติ Notification
        assert.ok(
            mock.calls.some(
                call =>
                    call.sql.startsWith(
                        "INSERT INTO notifications"
                    )
            )
        );

        // ต้องอัปเดต Bill Change Log เป็น Sent
        assert.ok(
            mock.calls.some(
                call =>
                    call.sql.startsWith(
                        "UPDATE bill_change_logs"
                    ) &&
                    call.params[0] === "Sent"
            )
        );

        // ตรวจสอบ URL LINE API
        assert.equal(
            mock.fetchRequests[0].url,
            "https://api.line.me/v2/bot/message/push"
        );

        // ตรวจสอบข้อความที่ส่ง
        const requestBody = JSON.parse(
            mock.fetchRequests[0].options.body
        );

        assert.equal(
            requestBody.to,
            "U_TEST_USER"
        );

        assert.match(
            requestBody.messages[0].text,
            /แจ้งปรับปรุงยอดค่าน้ำประปา/
        );
    }
);

// ==========================================
// TEST 2
// ลูกบ้านยังไม่ได้เชื่อม LINE
// ต้องเปลี่ยนสถานะเป็น NotRequired
// ==========================================

test(
    "Resident without LINE account must be marked NotRequired",
    async (t) => {
        const mock = setupMocks(t, {
            userExists: false
        });

        const result = await notifyBillChange(
            MOCK_LOG_ID
        );

        assert.equal(result.success, false);

        assert.equal(
            result.status,
            "NotRequired"
        );

        assert.equal(
            mock.getFetchCalls(),
            0
        );

        assert.equal(
            mock.getLogStatus(),
            "NotRequired"
        );

        // ต้องบันทึกประวัติ Notification
        assert.ok(
            mock.calls.some(
                call =>
                    call.sql.startsWith(
                        "INSERT INTO notifications"
                    )
            )
        );

        // ต้องไม่ส่ง LINE API
        assert.equal(
            mock.fetchRequests.length,
            0
        );
    }
);

// ==========================================
// TEST 3
// LINE API ส่งไม่สำเร็จ
// ต้องเปลี่ยนสถานะเป็น Failed
// ==========================================

test(
    "Failed LINE delivery must mark bill change notification as Failed",
    async (t) => {
        const mock = setupMocks(t, {
            lineResponse: {
                ok: false,
                status: 400,
                text: async () => "Bad Request"
            }
        });

        const result = await notifyBillChange(
            MOCK_LOG_ID
        );

        assert.equal(result.success, false);

        assert.equal(
            result.status,
            "Failed"
        );

        assert.equal(
            mock.getFetchCalls(),
            1
        );

        assert.equal(
            mock.getLogStatus(),
            "Failed"
        );

        // ต้องบันทึก Notification เป็น Failed
        assert.ok(
            mock.calls.some(
                call =>
                    call.sql.startsWith(
                        "UPDATE notifications"
                    ) &&
                    call.params.includes("Failed")
            )
        );

        // ต้องเปลี่ยน Bill Change Log เป็น Failed
        assert.ok(
            mock.calls.some(
                call =>
                    call.sql.startsWith(
                        "UPDATE bill_change_logs"
                    ) &&
                    call.params[0] === "Failed"
            )
        );
    }
);

// ==========================================
// TEST 4
// Log ถูกประมวลผลไปแล้ว
// ต้องไม่ส่งซ้ำ
// ==========================================

test(
    "Already processed bill change log must not be sent again",
    async (t) => {
        const mock = setupMocks(t, {
            claimSuccess: false
        });

        const result = await notifyBillChange(
            MOCK_LOG_ID
        );

        assert.equal(result.success, false);

        assert.equal(
            result.status,
            "Skipped"
        );

        // ต้องไม่เรียก LINE API
        assert.equal(
            mock.getFetchCalls(),
            0
        );

        // ต้องไม่สร้าง Notification ใหม่
        assert.ok(
            !mock.calls.some(
                call =>
                    call.sql.startsWith(
                        "INSERT INTO notifications"
                    )
            )
        );

        // ต้องไม่ค้นหาข้อมูลลูกบ้าน
        assert.ok(
            !mock.calls.some(
                call =>
                    call.sql.includes("FROM users")
            )
        );

        // สถานะเดิมต้องยังเป็น Pending
        assert.equal(
            mock.getLogStatus(),
            "Pending"
        );
    }
);
