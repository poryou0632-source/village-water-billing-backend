import test from "node:test";
import assert from "node:assert/strict";
import { generateBills } from "../src/services/billingService.js";

// =====================================
// MOCK DATABASE
// =====================================

function createMockPool({
    updateAffectedRows = 1,
    failLogInsert = false,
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

        // Overdue เป็น EffectiveStatus ที่คำนวณจาก DueDate
        // สถานะจริงใน DB ยังคงเป็น Unpaid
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
            calls.push({ action: "commit" });
        },

        async rollback() {
            calls.push({ action: "rollback" });
        },

        release() {
            calls.push({ action: "release" });
        },

        async query(sql, params = []) {
            const normalizedSQL = sql.replace(/\s+/g, " ").trim();

            calls.push({
                action: "query",
                sql: normalizedSQL,
                params
            });

            // 1. อ่านบิลเดิม
            if (normalizedSQL.includes("FROM bills b")) {
                return [oldBill ? [oldBill] : [], []];
            }

            // 2. ตรวจสอบคำร้องเปลี่ยนมิเตอร์
            if (normalizedSQL.includes("FROM meter_change_requests r")) {
                return [[], []];
            }

            // 3. อ่านรายการมิเตอร์ที่ยืนยันแล้ว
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

            // 4. ปรับปรุงบิลเดิม
            if (normalizedSQL.startsWith("UPDATE bills")) {
                return [{
                    affectedRows: updateAffectedRows
                }, []];
            }

            // 5. บันทึกประวัติการเปลี่ยนแปลง
            if (normalizedSQL.includes("INSERT INTO bill_change_logs")) {
                if (failLogInsert) {
                    throw new Error(
                        "Mock bill_change_logs INSERT failure"
                    );
                }

                return [{ affectedRows: 1 }, []];
            }

            // 6. สร้างบิลใหม่
            if (normalizedSQL.startsWith("INSERT INTO bills")) {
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

// =====================================
// TEST 1: UPDATE และ INSERT LOG สำเร็จ
// ต้อง COMMIT
// =====================================

test("Successful bill update and log insert must commit", async () => {
    const mockPool = createMockPool();

    const result = await generateBills("2026-10", mockPool);

    assert.equal(result.updated, 1);

    assert.ok(
        mockPool.calls.some(call => call.action === "commit")
    );

    assert.ok(
        !mockPool.calls.some(call => call.action === "rollback")
    );

    assert.ok(
        mockPool.calls.some(
            call =>
                call.action === "query" &&
                call.sql.includes("INSERT INTO bill_change_logs")
        )
    );
});

// =====================================
// TEST 2: INSERT LOG ล้มเหลว
// ต้อง ROLLBACK
// =====================================

test("Failed log insert must rollback the bill update", async () => {
    const mockPool = createMockPool({
        failLogInsert: true
    });

    await assert.rejects(
        generateBills("2026-10", mockPool),
        /Mock bill_change_logs INSERT failure/
    );

    assert.ok(
        mockPool.calls.some(call => call.action === "rollback")
    );

    assert.ok(
        !mockPool.calls.some(call => call.action === "commit")
    );
});

// =====================================
// TEST 3: UPDATE ไม่สำเร็จ
// ต้องไม่ INSERT LOG
// =====================================

test("Failed bill update must not insert change log", async () => {
    const mockPool = createMockPool({
        updateAffectedRows: 0
    });

    const result = await generateBills("2026-10", mockPool);

    assert.equal(result.updated, 0);
    assert.equal(result.unchanged, 1);

    assert.ok(
        !mockPool.calls.some(
            call =>
                call.action === "query" &&
                call.sql.includes("INSERT INTO bill_change_logs")
        )
    );

    assert.ok(
        mockPool.calls.some(call => call.action === "commit")
    );

    assert.ok(
        !mockPool.calls.some(call => call.action === "rollback")
    );
});

// =====================================
// TEST 4: ลูกค้าคนเดียวมี Reading 2 รายการ
// ต้องสร้างบิลเพียง 1 ใบ
// =====================================

test(
    "Multiple readings for the same customer must not create duplicate bills",
    async () => {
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

        const result = await generateBills("2026-10", mockPool);

        const billInsertCalls = mockPool.calls.filter(
            call =>
                call.action === "query" &&
                call.sql.startsWith("INSERT INTO bills")
        );

        assert.equal(result.created, 1);
        assert.equal(billInsertCalls.length, 1);
        assert.equal(result.skippedCount, 1);

        assert.ok(
            result.skipped.some(
                item =>
                    item.reason ===
                    "ลูกบ้านรายนี้มีบิลในเดือนนี้แล้ว"
            )
        );

        assert.ok(
            mockPool.calls.some(call => call.action === "commit")
        );

        assert.ok(
            !mockPool.calls.some(call => call.action === "rollback")
        );
    }
);

// =====================================
// TEST 5: มีบิลเดิมแล้ว แต่มี Reading ใหม่
// ต้องไม่สร้างบิลเพิ่ม
// =====================================

test(
    "Existing customer bill must prevent creating another bill",
    async () => {
        const mockPool = createMockPool({
            existingBill: true,
            existingBillReadingID: 999,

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

        const result = await generateBills("2026-10", mockPool);

        const billInsertCalls = mockPool.calls.filter(
            call =>
                call.action === "query" &&
                call.sql.startsWith("INSERT INTO bills")
        );

        assert.equal(result.created, 0);
        assert.equal(billInsertCalls.length, 0);
        assert.equal(result.skippedCount, 1);

        assert.ok(
            result.skipped.some(
                item =>
                    item.reason ===
                    "ลูกบ้านรายนี้มีบิลในเดือนนี้แล้ว"
            )
        );

        assert.ok(
            mockPool.calls.some(call => call.action === "commit")
        );

        assert.ok(
            !mockPool.calls.some(call => call.action === "rollback")
        );
    }
);

// =====================================
// TEST 6: มี Protected Payment
// ต้องไม่ปรับยอดบิล
// =====================================

test(
    "Protected payment must prevent automatic bill update",
    async () => {
        const mockPool = createMockPool({
            existingBill: true,
            hasProtectedPayment: 1,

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

        const result = await generateBills("2026-10", mockPool);

        const updateCalls = mockPool.calls.filter(
            call =>
                call.action === "query" &&
                call.sql.startsWith("UPDATE bills")
        );

        const logCalls = mockPool.calls.filter(
            call =>
                call.action === "query" &&
                call.sql.includes("INSERT INTO bill_change_logs")
        );

        assert.equal(result.updated, 0);
        assert.equal(result.unchanged, 1);
        assert.equal(updateCalls.length, 0);
        assert.equal(logCalls.length, 0);

        assert.ok(
            result.skipped.some(
                item =>
                    item.reason ===
                    "พบ Payment ที่กำลังดำเนินการหรือยืนยันแล้ว"
            )
        );

        assert.ok(
            mockPool.calls.some(call => call.action === "commit")
        );

        assert.ok(
            !mockPool.calls.some(call => call.action === "rollback")
        );
    }
);

// =====================================
// TEST 7: Overdue สามารถปรับยอดได้
// ต้องไม่เปลี่ยน Status จริงของบิล
// =====================================

test(
    "Overdue bill can be updated without changing its database status",
    async () => {
        const mockPool = createMockPool({
            existingBill: true,
            effectiveStatus: "Overdue",
            hasProtectedPayment: 0
        });

        const result = await generateBills("2026-10", mockPool);

        const updateCalls = mockPool.calls.filter(
            call =>
                call.action === "query" &&
                call.sql.startsWith("UPDATE bills")
        );

        const logCalls = mockPool.calls.filter(
            call =>
                call.action === "query" &&
                call.sql.includes("INSERT INTO bill_change_logs")
        );

        assert.equal(result.updated, 1);
        assert.equal(updateCalls.length, 1);
        assert.equal(logCalls.length, 1);

        // UPDATE ต้องไม่แก้ไข Status
        assert.ok(
            !/SET\s+Status\s*=|,\s*Status\s*=/i.test(updateCalls[0].sql)
        );

        // เงื่อนไข UPDATE ต้องรองรับสถานะจริง Unpaid
        // และ Overdue ตาม SQL ที่เขียนไว้
        assert.match(
            updateCalls[0].sql,
            /Status IN\s*\('Unpaid',\s*'Overdue'\)/i
        );

        // ต้องบันทึกประวัติการเปลี่ยนแปลง
        assert.ok(
            mockPool.calls.some(call => call.action === "commit")
        );

        assert.ok(
            !mockPool.calls.some(call => call.action === "rollback")
        );
    }
);