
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
    claimSuccess = true,
    initialStatus = "Pending",
    initialRetryCount = 0,
    processingIsStale = false
} = {}) {
    const calls = [];

    let currentLogStatus = initialStatus;
    let currentRetryCount = initialRetryCount;
    let currentProcessingAt = processingIsStale
        ? "2026-01-01 00:00:00"
        : null;

    const mockExecute = async (sql, params = []) => {
        const normalizedSQL = sql.replace(/\s+/g, " ").trim();

        calls.push({
            sql: normalizedSQL,
            params
        });

        // ----------------------------------
        // 1. UPDATE bill_change_logs
        // ----------------------------------

        if (normalizedSQL.startsWith("UPDATE bill_change_logs")) {

            // Claim notification: Pending / Failed / Processing
            if (normalizedSQL.includes("SET RetryCount = RetryCount +")) {
                let canClaim = false;

                if (currentLogStatus === "Pending") {
                    canClaim = true;
                } else if (
                    currentLogStatus === "Failed" &&
                    currentRetryCount < 3
                ) {
                    canClaim = true;
                } else if (
                    currentLogStatus === "Processing" &&
                    processingIsStale &&
                    currentRetryCount < 3
                ) {
                    canClaim = true;
                }

                if (!claimSuccess || !canClaim) {
                    return [{ affectedRows: 0 }, []];
                }

                if (
                    currentLogStatus === "Failed" ||
                    currentLogStatus === "Processing"
                ) {
                    currentRetryCount++;
                }

                currentLogStatus = "Processing";
                currentProcessingAt = "NOW";

                return [{ affectedRows: 1 }, []];
            }

            // Update status after sending
            if (normalizedSQL.includes("SET NotificationStatus = ?")) {
                currentLogStatus = params[0];
                currentProcessingAt = null;

                return [{ affectedRows: 1 }, []];
            }

            // Error: mark as Failed
            if (normalizedSQL.includes("SET NotificationStatus = 'Failed'")) {
                currentLogStatus = "Failed";
                currentProcessingAt = null;

                return [{ affectedRows: 1 }, []];
            }

            throw new Error(
                `Unexpected bill_change_logs UPDATE: ${normalizedSQL}`
            );
        }

        // ----------------------------------
        // 2. SELECT bill_change_logs
        // ----------------------------------

        if (normalizedSQL.includes("FROM bill_change_logs l")) {
            if (currentLogStatus !== "Processing") {
                return [[], []];
            }

            return [[{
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
            }], []];
        }

        // ----------------------------------
        // 3. SELECT users
        // ----------------------------------

        if (normalizedSQL.includes("FROM users")) {
            if (!userExists) {
                return [[], []];
            }

            return [[{
                UserID: 3001,
                CustomerID: 2001,
                LineUserID: lineUserId
            }], []];
        }

        // ----------------------------------
        // 4. INSERT notifications
        // ----------------------------------

        if (normalizedSQL.startsWith("INSERT INTO notifications")) {
            return [{
                insertId: MOCK_NOTIFICATION_ID
            }, []];
        }

        // ----------------------------------
        // 5. UPDATE notifications
        // ----------------------------------

        if (normalizedSQL.startsWith("UPDATE notifications")) {
            return [{ affectedRows: 1 }, []];
        }

        throw new Error(`Unexpected SQL: ${normalizedSQL}`);
    };

    return {
        calls,
        mockExecute,
        getLogStatus: () => currentLogStatus,
        getRetryCount: () => currentRetryCount,
        getProcessingAt: () => currentProcessingAt
    };
}

// ==========================================
// MOCK SETUP
// ==========================================

function setupMocks(t, {
    userExists = true,
    lineUserId = "U_TEST_USER",
    claimSuccess = true,
    initialStatus = "Pending",
    initialRetryCount = 0,
    processingIsStale = false,
    lineResponse = {
        ok: true,
        status: 200,
        text: async () => ""
    }
} = {}) {
    const database = createMockDatabase({
        userExists,
        lineUserId,
        claimSuccess,
        initialStatus,
        initialRetryCount,
        processingIsStale
    });

    // Mock Database
    t.mock.method(
        pool,
        "execute",
        database.mockExecute
    );

    // Mock LINE Token
    const previousToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;

    process.env.LINE_CHANNEL_ACCESS_TOKEN =
        "MOCK_LINE_CHANNEL_ACCESS_TOKEN";

    t.after(() => {
        if (previousToken === undefined) {
            delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
        } else {
            process.env.LINE_CHANNEL_ACCESS_TOKEN = previousToken;
        }
    });

    // Mock LINE API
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
// ==========================================

test(
    "Bill change notification must be marked Sent after successful LINE delivery",
    async (t) => {
        const mock = setupMocks(t);

        const result = await notifyBillChange(MOCK_LOG_ID);

        assert.equal(result.success, true);
        assert.equal(result.status, "Sent");
        assert.equal(result.logId, MOCK_LOG_ID);
        assert.equal(result.notificationId, MOCK_NOTIFICATION_ID);

        assert.equal(mock.getFetchCalls(), 1);
        assert.equal(mock.getLogStatus(), "Sent");

        assert.equal(mock.getRetryCount(), 0);
        assert.equal(mock.getProcessingAt(), null);

        assert.ok(mock.calls.some(
            call => call.sql.includes("SET RetryCount = RetryCount +")
        ));

        assert.ok(mock.calls.some(
            call => call.sql.startsWith("INSERT INTO notifications")
        ));

        assert.ok(mock.calls.some(
            call =>
                call.sql.startsWith("UPDATE bill_change_logs") &&
                call.params[0] === "Sent"
        ));

        assert.equal(
            mock.fetchRequests[0].url,
            "https://api.line.me/v2/bot/message/push"
        );

        const requestBody = JSON.parse(
            mock.fetchRequests[0].options.body
        );

        assert.equal(requestBody.to, "U_TEST_USER");

        assert.match(
            requestBody.messages[0].text,
            /แจ้งปรับปรุงยอดค่าน้ำประปา/
        );
    }
);

// ==========================================
// TEST 2
// ลูกบ้านยังไม่ได้เชื่อม LINE
// ==========================================

test(
    "Resident without LINE account must be marked NotRequired",
    async (t) => {
        const mock = setupMocks(t, {
            userExists: false
        });

        const result = await notifyBillChange(MOCK_LOG_ID);

        assert.equal(result.success, false);
        assert.equal(result.status, "NotRequired");

        assert.equal(mock.getFetchCalls(), 0);
        assert.equal(mock.getLogStatus(), "NotRequired");
        assert.equal(mock.getProcessingAt(), null);

        assert.ok(mock.calls.some(
            call => call.sql.startsWith("INSERT INTO notifications")
        ));

        assert.equal(mock.fetchRequests.length, 0);
    }
);

// ==========================================
// TEST 3
// LINE API ส่งไม่สำเร็จ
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

        const result = await notifyBillChange(MOCK_LOG_ID);

        assert.equal(result.success, false);
        assert.equal(result.status, "Failed");

        assert.equal(mock.getFetchCalls(), 1);
        assert.equal(mock.getLogStatus(), "Failed");
        assert.equal(mock.getProcessingAt(), null);

        assert.ok(mock.calls.some(
            call =>
                call.sql.startsWith("UPDATE notifications") &&
                call.params.includes("Failed")
        ));

        assert.ok(mock.calls.some(
            call =>
                call.sql.startsWith("UPDATE bill_change_logs") &&
                call.params[0] === "Failed"
        ));
    }
);

// ==========================================
// TEST 4
// รายการไม่พร้อมประมวลผล ต้องไม่ส่งซ้ำ
// ==========================================

test(
    "Already processed bill change log must not be sent again",
    async (t) => {
        const mock = setupMocks(t, {
            claimSuccess: false
        });

        const result = await notifyBillChange(MOCK_LOG_ID);

        assert.equal(result.success, false);
        assert.equal(result.status, "Skipped");

        assert.equal(mock.getFetchCalls(), 0);
        assert.equal(mock.getLogStatus(), "Pending");

        assert.ok(!mock.calls.some(
            call => call.sql.startsWith("INSERT INTO notifications")
        ));

        assert.ok(!mock.calls.some(
            call => call.sql.includes("FROM users")
        ));
    }
);

// ==========================================
// TEST 5
// Failed สามารถ Retry ได้
// ==========================================

test(
    "Failed notification must be retried successfully",
    async (t) => {
        const mock = setupMocks(t, {
            initialStatus: "Failed",
            initialRetryCount: 0
        });

        const result = await notifyBillChange(MOCK_LOG_ID);

        assert.equal(result.success, true);
        assert.equal(result.status, "Sent");

        assert.equal(mock.getFetchCalls(), 1);
        assert.equal(mock.getLogStatus(), "Sent");

        assert.equal(mock.getRetryCount(), 1);
        assert.equal(mock.getProcessingAt(), null);
    }
);

// ==========================================
// TEST 6
// Processing ที่ค้างเกิน 10 นาที Retry ได้
// ==========================================

test(
    "Stale Processing notification must be recovered and retried",
    async (t) => {
        const mock = setupMocks(t, {
            initialStatus: "Processing",
            initialRetryCount: 1,
            processingIsStale: true
        });

        const result = await notifyBillChange(MOCK_LOG_ID);

        assert.equal(result.success, true);
        assert.equal(result.status, "Sent");

        assert.equal(mock.getFetchCalls(), 1);
        assert.equal(mock.getLogStatus(), "Sent");

        assert.equal(mock.getRetryCount(), 2);
        assert.equal(mock.getProcessingAt(), null);
    }
);

// ==========================================
// TEST 7
// Processing ที่ยังไม่เกิน 10 นาที
// ต้องไม่ Retry
// ==========================================

test(
    "Active Processing notification must not be retried",
    async (t) => {
        const mock = setupMocks(t, {
            initialStatus: "Processing",
            initialRetryCount: 1,
            processingIsStale: false
        });

        const result = await notifyBillChange(MOCK_LOG_ID);

        assert.equal(result.success, false);
        assert.equal(result.status, "Skipped");

        assert.equal(mock.getFetchCalls(), 0);
        assert.equal(mock.getLogStatus(), "Processing");

        assert.equal(mock.getRetryCount(), 1);

        assert.ok(!mock.calls.some(
            call => call.sql.startsWith("INSERT INTO notifications")
        ));
    }
);

// ==========================================
// TEST 8
// Retry ครบ 3 ครั้งแล้ว
// ต้องไม่ส่งซ้ำ
// ==========================================

test(
    "Notification that reached retry limit must not be retried",
    async (t) => {
        const mock = setupMocks(t, {
            initialStatus: "Failed",
            initialRetryCount: 3
        });

        const result = await notifyBillChange(MOCK_LOG_ID);

        assert.equal(result.success, false);
        assert.equal(result.status, "Skipped");

        assert.equal(mock.getFetchCalls(), 0);
        assert.equal(mock.getLogStatus(), "Failed");

        assert.equal(mock.getRetryCount(), 3);

        assert.ok(!mock.calls.some(
            call => call.sql.startsWith("INSERT INTO notifications")
        ));
    }
);
