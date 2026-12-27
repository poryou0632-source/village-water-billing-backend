import test from "node:test";
import assert from "node:assert/strict";
import { generateBills } from "../src/services/billingService.js";

function createMockPool({
    updateAffectedRows = 1,
    failLogInsert = false,
    failBillNotificationInsert = false,
    existingBill = true,
    existingBillReadingID = 1001,
    hasProtectedPayment = 0,
    effectiveStatus = "Unpaid",
    readings = null
} = {}) {
    const calls = [];

    const oldBill = existingBill ? {
        BillID: 5001,
        CustomerID: 3001,
        ReadingID: existingBillReadingID,
        UsageUnit: 10,
        Amount: 60,
        Status: "Unpaid",
        BillingMonth: "2026-10-01",
        EffectiveStatus: effectiveStatus,
        HasProtectedPayment: hasProtectedPayment
    } : null;

    const connection = {
        async beginTransaction() {
            calls.push({ action: "beginTransaction" });
        },

        async commit() {
            calls.push({
                action: "commit",
                order: calls.length + 1
            });
        },

        async rollback() {
            calls.push({ action: "rollback" });
        },

        release() {
            calls.push({
                action: "release",
                order: calls.length + 1
            });
        },

        async query(sql, params = []) {
            const normalizedSQL = sql.replace(/\s+/g, " ").trim();

            calls.push({
                action: "query",
                sql: normalizedSQL,
                params
            });

            if (normalizedSQL.includes("FROM bills b")) {
                return [oldBill ? [oldBill] : [], []];
            }

            if (normalizedSQL.includes("FROM meter_change_requests r")) {
                return [[], []];
            }

            if (normalizedSQL.includes("FROM meter_readings mr")) {
                const mockReadings = readings ?? [{
                    ReadingID: 1001,
                    MeterID: 2001,
                    ReadingMonth: "2026-10-01",
                    PreviousReading: 100,
                    CurrentReading: 120,
                    UsageUnit: 20,
                    ReadingStatus: "Confirmed",
                    CustomerID: 3001,
                    CustomerStatus: "Active",
                    MeterStatus: "Active",
                    ChangeRequestID: null
                }];

                return [mockReadings, []];
            }

            if (normalizedSQL.startsWith("UPDATE bills")) {
                return [{
                    affectedRows: updateAffectedRows
                }, []];
            }

            if (normalizedSQL.includes("INSERT INTO bill_change_logs")) {
                if (failLogInsert) {
                    throw new Error("Mock bill_change_logs INSERT failure");
                }

                return [{
                    affectedRows: 1,
                    insertId: 70001
                }, []];
            }

            if (normalizedSQL.startsWith("INSERT INTO bills")) {
                return [{
                    affectedRows: 1,
                    insertId: 999001
                }, []];
            }

            if (normalizedSQL.includes("INSERT INTO bill_notification_logs")) {
                if (failBillNotificationInsert) {
                    throw new Error("Mock bill_notification_logs INSERT failure");
                }

                return [{
                    affectedRows: 1,
                    insertId: 999001
                }, []];
            }

            throw new Error(`Unexpected SQL: ${normalizedSQL}`);
        }
    };

    return {
        calls,
        async getConnection() {
            return connection;
        }
    };
}

// TEST 1: UPDATE และ INSERT LOG สำเร็จ
test("Successful bill update and log insert must commit", async () => {
    const mockPool = createMockPool();
    const mockNotifier = async () => ({
        success: true,
        status: "Sent"
    });

    const result = await generateBills(
        "2026-10",
        mockPool,
        mockNotifier
    );

    assert.equal(result.updated, 1);
    assert.ok(mockPool.calls.some(c => c.action === "commit"));
    assert.ok(!mockPool.calls.some(c => c.action === "rollback"));
    assert.ok(mockPool.calls.some(
        c => c.action === "query" &&
            c.sql.includes("INSERT INTO bill_change_logs")
    ));
});

// TEST 2: INSERT LOG ล้มเหลว ต้อง ROLLBACK
test("Failed log insert must rollback the bill update", async () => {
    const mockPool = createMockPool({ failLogInsert: true });

    let notifierCalls = 0;
    const mockNotifier = async () => {
        notifierCalls++;
        return { success: true, status: "Sent" };
    };

    await assert.rejects(
        generateBills("2026-10", mockPool, mockNotifier),
        /Mock bill_change_logs INSERT failure/
    );

    assert.equal(notifierCalls, 0);
    assert.ok(mockPool.calls.some(c => c.action === "rollback"));
    assert.ok(!mockPool.calls.some(c => c.action === "commit"));
});

// TEST 3: UPDATE ไม่สำเร็จ ต้องไม่ INSERT LOG
test("Failed bill update must not insert change log", async () => {
    const mockPool = createMockPool({ updateAffectedRows: 0 });

    const result = await generateBills(
        "2026-10",
        mockPool,
        async () => ({ success: true, status: "Sent" })
    );

    assert.equal(result.updated, 0);
    assert.equal(result.unchanged, 1);

    assert.ok(!mockPool.calls.some(
        c => c.action === "query" &&
            c.sql.includes("INSERT INTO bill_change_logs")
    ));

    assert.ok(mockPool.calls.some(c => c.action === "commit"));
    assert.ok(!mockPool.calls.some(c => c.action === "rollback"));
});

// TEST 4: ลูกค้าคนเดียวมี Reading 2 รายการ
test("Multiple readings for the same customer must not create duplicate bills", async () => {
    const mockPool = createMockPool({
        existingBill: false,
        readings: [
            {
                ReadingID: 1001,
                MeterID: 2001,
                ReadingMonth: "2026-10-01",
                PreviousReading: 100,
                CurrentReading: 120,
                UsageUnit: 20,
                ReadingStatus: "Confirmed",
                CustomerID: 3001,
                CustomerStatus: "Active",
                MeterStatus: "Active",
                ChangeRequestID: null
            },
            {
                ReadingID: 1002,
                MeterID: 2001,
                ReadingMonth: "2026-10-01",
                PreviousReading: 120,
                CurrentReading: 130,
                UsageUnit: 10,
                ReadingStatus: "Confirmed",
                CustomerID: 3001,
                CustomerStatus: "Active",
                MeterStatus: "Active",
                ChangeRequestID: null
            }
        ]
    });

    const result = await generateBills(
        "2026-10",
        mockPool,
        async () => ({ success: true, status: "Sent" })
    );

    const inserts = mockPool.calls.filter(
        c => c.action === "query" &&
            c.sql.startsWith("INSERT INTO bills")
    );

    assert.equal(result.created, 1);
    assert.equal(inserts.length, 1);
    assert.equal(result.skippedCount, 1);
    assert.ok(mockPool.calls.some(c => c.action === "commit"));
});

// TEST 5: สร้างบิลใหม่แล้วต้องสร้างคิวแจ้งเตือนใน Transaction เดียวกัน
test("New bill must create a pending bill notification queue entry", async () => {
    const mockPool = createMockPool({
        existingBill: false,
        readings: [{
            ReadingID: 1001,
            MeterID: 2001,
            ReadingMonth: "2026-10-01",
            PreviousReading: 100,
            CurrentReading: 120,
            UsageUnit: 20,
            ReadingStatus: "Confirmed",
            CustomerID: 3001,
            CustomerStatus: "Active",
            MeterStatus: "Active",
            ChangeRequestID: null
        }]
    });

    const result = await generateBills(
        "2026-10",
        mockPool,
        async () => ({ success: true, status: "Sent" })
    );

    const billInsertIndex = mockPool.calls.findIndex(
        c => c.action === "query" &&
            c.sql.startsWith("INSERT INTO bills")
    );

    const queueInsertIndex = mockPool.calls.findIndex(
        c => c.action === "query" &&
            c.sql.includes("INSERT INTO bill_notification_logs")
    );

    const commitIndex = mockPool.calls.findIndex(
        c => c.action === "commit"
    );

    assert.equal(result.created, 1);
    assert.ok(billInsertIndex !== -1);
    assert.ok(queueInsertIndex > billInsertIndex);
    assert.ok(commitIndex > queueInsertIndex);

    const queueInsert = mockPool.calls[queueInsertIndex];
    assert.deepEqual(queueInsert.params, [999001]);
    assert.ok(!mockPool.calls.some(c => c.action === "rollback"));
});

// TEST 6: สร้างคิวแจ้งเตือนบิลใหม่ไม่สำเร็จ ต้อง Rollback ทั้ง Transaction
test("Failed new-bill notification queue insert must rollback the new bill", async () => {
    const mockPool = createMockPool({
        existingBill: false,
        failBillNotificationInsert: true,
        readings: [{
            ReadingID: 1001,
            MeterID: 2001,
            ReadingMonth: "2026-10-01",
            PreviousReading: 100,
            CurrentReading: 120,
            UsageUnit: 20,
            ReadingStatus: "Confirmed",
            CustomerID: 3001,
            CustomerStatus: "Active",
            MeterStatus: "Active",
            ChangeRequestID: null
        }]
    });

    await assert.rejects(
        generateBills("2026-10", mockPool),
        /Mock bill_notification_logs INSERT failure/
    );

    assert.ok(mockPool.calls.some(c => c.action === "rollback"));
    assert.ok(!mockPool.calls.some(c => c.action === "commit"));
});

// TEST 7: มีบิลเดิมแล้ว ต้องไม่สร้างบิลเพิ่ม
test("Existing customer bill must prevent creating another bill", async () => {
    const mockPool = createMockPool({
        existingBill: true,
        existingBillReadingID: 999
    });

    const result = await generateBills(
        "2026-10",
        mockPool,
        async () => ({ success: true, status: "Sent" })
    );

    const inserts = mockPool.calls.filter(
        c => c.action === "query" &&
            c.sql.startsWith("INSERT INTO bills")
    );

    assert.equal(result.created, 0);
    assert.equal(inserts.length, 0);
    assert.equal(result.skippedCount, 1);
    assert.ok(mockPool.calls.some(c => c.action === "commit"));
});

// TEST 8: มี Protected Payment ต้องไม่ปรับยอด
test("Protected payment must prevent automatic bill update", async () => {
    const mockPool = createMockPool({
        hasProtectedPayment: 1
    });

    const result = await generateBills(
        "2026-10",
        mockPool,
        async () => ({ success: true, status: "Sent" })
    );

    const updates = mockPool.calls.filter(
        c => c.action === "query" &&
            c.sql.startsWith("UPDATE bills")
    );

    const logs = mockPool.calls.filter(
        c => c.action === "query" &&
            c.sql.includes("INSERT INTO bill_change_logs")
    );

    assert.equal(result.updated, 0);
    assert.equal(updates.length, 0);
    assert.equal(logs.length, 0);
    assert.ok(mockPool.calls.some(c => c.action === "commit"));
});

// TEST 9: Overdue ปรับยอดได้โดยไม่เปลี่ยน Status จริง
test("Overdue bill can be updated without changing its database status", async () => {
    const mockPool = createMockPool({
        effectiveStatus: "Overdue"
    });

    const result = await generateBills(
        "2026-10",
        mockPool,
        async () => ({ success: true, status: "Sent" })
    );

    const update = mockPool.calls.find(
        c => c.action === "query" &&
            c.sql.startsWith("UPDATE bills")
    );

    assert.equal(result.updated, 1);
    assert.ok(update);

    assert.ok(
        !/SET\s+Status\s*=|,\s*Status\s*=/i.test(update.sql)
    );

    assert.ok(mockPool.calls.some(c => c.action === "commit"));
});

// TEST 10: แจ้งเตือนหลัง COMMIT และ RELEASE
test("Bill change notification must run after commit and connection release", async () => {
    const mockPool = createMockPool();

    let notifierCallCount = 0;
    let receivedLogId = null;
    let notifierCallIndex = -1;

    const mockNotifier = async (logId) => {
        notifierCallCount++;
        receivedLogId = logId;
        notifierCallIndex = mockPool.calls.length;

        return {
            success: true,
            status: "Sent",
            logId
        };
    };

    const result = await generateBills(
        "2026-10",
        mockPool,
        mockNotifier
    );

    const commitIndex = mockPool.calls.findIndex(
        c => c.action === "commit"
    );

    const releaseIndex = mockPool.calls.findIndex(
        c => c.action === "release"
    );

    assert.equal(result.updated, 1);
    assert.equal(notifierCallCount, 1);
    assert.equal(receivedLogId, 70001);

    assert.ok(commitIndex !== -1);
    assert.ok(releaseIndex > commitIndex);
    assert.ok(notifierCallIndex > releaseIndex);

    assert.deepEqual(result.notificationSummary, {
        total: 1,
        sent: 1,
        failed: 0,
        notRequired: 0
    });

    assert.ok(!mockPool.calls.some(c => c.action === "rollback"));
});

// TEST 11: แจ้งเตือนล้มเหลวหลัง COMMIT
test("Notification failure after commit must not rollback bill update", async () => {
    const mockPool = createMockPool();

    let notifierCallCount = 0;

    const mockNotifier = async () => {
        notifierCallCount++;
        throw new Error("Mock LINE notification failure");
    };

    const result = await generateBills(
        "2026-10",
        mockPool,
        mockNotifier
    );

    assert.equal(result.updated, 1);
    assert.equal(notifierCallCount, 1);

    assert.deepEqual(result.notificationSummary, {
        total: 1,
        sent: 0,
        failed: 1,
        notRequired: 0
    });

    assert.ok(mockPool.calls.some(c => c.action === "commit"));
    assert.ok(mockPool.calls.some(c => c.action === "release"));
    assert.ok(!mockPool.calls.some(c => c.action === "rollback"));
});

// TEST 12: Transaction ล้มเหลว ต้องไม่เรียก Notifier
test("Failed transaction must not send bill change notification", async () => {
    const mockPool = createMockPool({
        failLogInsert: true
    });

    let notifierCallCount = 0;

    const mockNotifier = async () => {
        notifierCallCount++;
        return { success: true, status: "Sent" };
    };

    await assert.rejects(
        generateBills("2026-10", mockPool, mockNotifier),
        /Mock bill_change_logs INSERT failure/
    );

    assert.equal(notifierCallCount, 0);
    assert.ok(mockPool.calls.some(c => c.action === "rollback"));
    assert.ok(!mockPool.calls.some(c => c.action === "commit"));
});