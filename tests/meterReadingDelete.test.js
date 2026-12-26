
import test from "node:test";
import assert from "node:assert/strict";
import { pool } from "../src/config/db.js";
import { deleteMeterReading } from "../src/controllers/meterController.js";

// =====================================
// MOCK HELPERS
// =====================================

function createMockConnection({
    readingExists = true,
    billExists = false,
    deleteAffectedRows = 1
} = {}) {
    const calls = [];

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

            // ตรวจ DELETE ก่อน SELECT
            if (normalizedSQL.startsWith("DELETE FROM meter_readings")) {
                return [
                    {
                        affectedRows: deleteAffectedRows
                    },
                    []
                ];
            }

            // SELECT meter_readings
            if (normalizedSQL.includes("FROM meter_readings")) {
                return [
                    readingExists
                        ? [
                            {
                                ReadingID: 1001,
                                MeterID: 2001,
                                ReadingMonth: "2026-10-01",
                                Status: "Confirmed"
                            }
                        ]
                        : [],
                    []
                ];
            }

            // SELECT bills
            if (normalizedSQL.includes("FROM bills")) {
                return [
                    billExists
                        ? [
                            {
                                BillID: 5001,
                                Status: "Unpaid"
                            }
                        ]
                        : [],
                    []
                ];
            }

            throw new Error(`Unexpected SQL: ${normalizedSQL}`);
        }
    };

    return { connection, calls };
}

function createMockResponse() {
    return {
        statusCode: 200,
        body: null,

        status(code) {
            this.statusCode = code;
            return this;
        },

        json(data) {
            this.body = data;
            return this;
        }
    };
}

async function runDeleteTest(t, options = {}) {
    const mock = createMockConnection(options);

    t.mock.method(
        pool,
        "getConnection",
        async () => mock.connection
    );

    const req = {
        params: {
            id: "1001"
        }
    };

    const res = createMockResponse();
    let nextError = null;

    await deleteMeterReading(req, res, (err) => {
        nextError = err;
    });

    return {
        ...mock,
        res,
        nextError
    };
}

// =====================================
// TEST 1: มีบิลเชื่อมโยง
// ต้องไม่ลบและ ROLLBACK
// =====================================

test("Reading with an existing bill must not be deleted", async (t) => {
    const result = await runDeleteTest(t, {
        readingExists: true,
        billExists: true
    });

    assert.equal(result.res.statusCode, 409);

    assert.equal(
        result.res.body.code,
        "METER_READING_HAS_BILL"
    );

    assert.ok(
        result.calls.some(
            (call) => call.action === "rollback"
        )
    );

    assert.ok(
        !result.calls.some(
            (call) =>
                call.action === "query" &&
                call.sql.startsWith("DELETE FROM meter_readings")
        )
    );

    assert.ok(
        !result.calls.some(
            (call) => call.action === "commit"
        )
    );

    assert.equal(result.nextError, null);
});

// =====================================
// TEST 2: ไม่มีบิลเชื่อมโยง
// ต้องลบและ COMMIT
// =====================================

test("Reading without a bill can be deleted", async (t) => {
    const result = await runDeleteTest(t, {
        readingExists: true,
        billExists: false
    });

    assert.equal(result.res.statusCode, 200);

    assert.equal(
        result.res.body.success,
        true
    );

    assert.ok(
        result.calls.some(
            (call) =>
                call.action === "query" &&
                call.sql.startsWith("DELETE FROM meter_readings")
        )
    );

    assert.ok(
        result.calls.some(
            (call) => call.action === "commit"
        )
    );

    assert.ok(
        !result.calls.some(
            (call) => call.action === "rollback"
        )
    );

    assert.equal(result.nextError, null);
});

// =====================================
// TEST 3: ไม่พบ Reading
// ต้องตอบกลับ 404 และ ROLLBACK
// =====================================

test("Missing ReadingID must return 404", async (t) => {
    const result = await runDeleteTest(t, {
        readingExists: false,
        billExists: false
    });

    assert.equal(result.res.statusCode, 404);

    assert.equal(
        result.res.body.success,
        false
    );

    assert.ok(
        result.calls.some(
            (call) => call.action === "rollback"
        )
    );

    assert.ok(
        !result.calls.some(
            (call) =>
                call.action === "query" &&
                call.sql.startsWith("DELETE FROM meter_readings")
        )
    );

    assert.ok(
        !result.calls.some(
            (call) => call.action === "commit"
        )
    );

    assert.equal(result.nextError, null);
});

// =====================================
// TEST 4: ReadingID ไม่ถูกต้อง
// ต้องตอบกลับ 400
// และไม่เปิด Connection
// =====================================

test("Invalid ReadingID must return 400 without opening a connection", async (t) => {
    const mock = createMockConnection();

    let connectionRequested = false;

    t.mock.method(
        pool,
        "getConnection",
        async () => {
            connectionRequested = true;
            return mock.connection;
        }
    );

    const req = {
        params: {
            id: "abc"
        }
    };

    const res = createMockResponse();
    let nextError = null;

    await deleteMeterReading(req, res, (err) => {
        nextError = err;
    });

    assert.equal(res.statusCode, 400);

    assert.equal(
        res.body.success,
        false
    );

    assert.equal(connectionRequested, false);
    assert.equal(mock.calls.length, 0);
    assert.equal(nextError, null);
});

// =====================================
// TEST 5: DELETE ไม่สำเร็จ
// ต้อง ROLLBACK และส่ง Error
// =====================================

test("Delete failure must rollback and forward error", async (t) => {
    const result = await runDeleteTest(t, {
        readingExists: true,
        billExists: false,
        deleteAffectedRows: 0
    });

    assert.equal(result.res.body, null);

    assert.ok(
        result.calls.some(
            (call) => call.action === "rollback"
        )
    );

    assert.ok(
        !result.calls.some(
            (call) => call.action === "commit"
        )
    );

    assert.ok(result.nextError instanceof Error);

    assert.match(
        result.nextError.message,
        /ไม่สามารถลบรายการอ่านมิเตอร์ได้/
    );
});