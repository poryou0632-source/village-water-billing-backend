
import test from "node:test";
import assert from "node:assert/strict";

import {
    canAutoUpdateExistingBill,
    generateBills
} from "../src/services/billingService.js";

// 1. Unpaid ไม่มี Payment ที่ป้องกันการแก้ไข
test("Unpaid without protected payment can be updated", () => {
    const bill = {
        EffectiveStatus: "Unpaid",
        HasProtectedPayment: 0
    };

    const result = canAutoUpdateExistingBill(bill);

    assert.equal(result.allowed, true);
    assert.equal(result.reason, null);
});

// 2. Overdue ไม่มี Payment ที่ป้องกันการแก้ไข
test("Overdue without protected payment can be updated", () => {
    const bill = {
        EffectiveStatus: "Overdue",
        HasProtectedPayment: 0
    };

    const result = canAutoUpdateExistingBill(bill);

    assert.equal(result.allowed, true);
});

// 3. มี Payment Pending
test("Pending payment prevents automatic bill update", () => {
    const bill = {
        EffectiveStatus: "Unpaid",
        HasProtectedPayment: 1
    };

    const result = canAutoUpdateExistingBill(bill);

    assert.equal(result.allowed, false);
});

// 4. มี Payment UnderReview
test("UnderReview payment prevents automatic bill update", () => {
    const bill = {
        EffectiveStatus: "Unpaid",
        HasProtectedPayment: 1
    };

    const result = canAutoUpdateExistingBill(bill);

    assert.equal(result.allowed, false);
});

// 5. มี Payment Verified
test("Verified payment prevents automatic bill update", () => {
    const bill = {
        EffectiveStatus: "Unpaid",
        HasProtectedPayment: 1
    };

    const result = canAutoUpdateExistingBill(bill);

    assert.equal(result.allowed, false);
});

// 6. Paid ห้ามปรับยอดอัตโนมัติ
test("Paid bill cannot be automatically updated", () => {
    const bill = {
        EffectiveStatus: "Paid",
        HasProtectedPayment: 0
    };

    const result = canAutoUpdateExistingBill(bill);

    assert.equal(result.allowed, false);
});

// 7. PendingVerification ห้ามปรับยอดอัตโนมัติ
test("PendingVerification bill cannot be automatically updated", () => {
    const bill = {
        EffectiveStatus: "PendingVerification",
        HasProtectedPayment: 0
    };

    const result = canAutoUpdateExistingBill(bill);

    assert.equal(result.allowed, false);
});

// 8. Cancelled ห้ามปรับยอดอัตโนมัติ
test("Cancelled bill cannot be automatically updated", () => {
    const bill = {
        EffectiveStatus: "Cancelled",
        HasProtectedPayment: 0
    };

    const result = canAutoUpdateExistingBill(bill);

    assert.equal(result.allowed, false);
});

// 9. เดือนตั้งต้นต้องไม่สร้างบิล
test("September 2026 is a base month and must not generate bills", async () => {
    const result = await generateBills("2026-09");

    assert.equal(result.success, true);
    assert.equal(result.readingMonth, "2026-09");
    assert.equal(result.billingMonth, null);
    assert.equal(result.created, 0);
    assert.equal(result.updated, 0);
    assert.equal(result.unchanged, 0);
    assert.deepEqual(result.skipped, []);
});

// 10. ปฏิเสธรูปแบบเดือนที่ไม่ถูกต้อง
test("Invalid month format must be rejected", async () => {
    await assert.rejects(
        generateBills("2026-9"),
        /กรุณาระบุเดือนในรูปแบบ YYYY-MM/
    );
});

// 11. ปฏิเสธเดือนที่ไม่มีอยู่จริง
test("Invalid calendar month must be rejected", async () => {
    await assert.rejects(
        generateBills("2026-13"),
        /กรุณาระบุเดือนในรูปแบบ YYYY-MM/
    );
});