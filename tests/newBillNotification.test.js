
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { notifyNewBill } from '../src/services/notificationService.js';

const originalExecute = pool.execute;
const originalFetch = globalThis.fetch;

const originalEnv = {
    token: process.env.LINE_CHANNEL_ACCESS_TOKEN,
    frontendUrl: process.env.FRONTEND_PUBLIC_URL
};

const BILL = {
    BillID: 88001,
    CustomerID: 501,
    Amount: '120.00',
    DueDate: '2026-12-31',
    PublicToken: 'a'.repeat(64),
    BillingMonthLabel: '2026-12',
    DueDateLabel: '31/12/2026',
    ReferenceNo: 'WTR2612-88001',
    CustomerName: 'ทดสอบ'
};

function setupMock({
    claimAffectedRows = 1,
    residentUsers = [
        {
            UserID: 901,
            CustomerID: 501,
            LineUserID: 'U-test-line-id'
        }
    ],
    fetchOk = true
} = {}) {
    const calls = [];

    pool.execute = async (sql, params = []) => {
        const normalized = String(sql)
            .replace(/\s+/g, ' ')
            .trim();

        calls.push({ sql: normalized, params });

        if (normalized.startsWith('UPDATE bill_notification_logs')) {
            return [{ affectedRows: claimAffectedRows }];
        }

        if (normalized.startsWith('SELECT b.BillID')) {
            return [[{ ...BILL }]];
        }

        if (normalized.startsWith('SELECT UserID, CustomerID, LineUserID')) {
            return [residentUsers];
        }

        if (normalized.startsWith('INSERT INTO notifications')) {
            return [{ insertId: 99001 }];
        }

        if (normalized.startsWith('UPDATE notifications')) {
            return [{ affectedRows: 1 }];
        }

        throw new Error(`Unexpected SQL in test: ${normalized}`);
    };

    globalThis.fetch = async () => ({
        ok: fetchOk,
        status: fetchOk ? 200 : 400,
        text: async () => 'Bad Request'
    });

    return calls;
}

beforeEach(() => {
    process.env.LINE_CHANNEL_ACCESS_TOKEN = 'test-token';
    process.env.FRONTEND_PUBLIC_URL = 'https://example.test';
});

afterEach(() => {
    pool.execute = originalExecute;
    globalThis.fetch = originalFetch;

    if (originalEnv.token === undefined) {
        delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
    } else {
        process.env.LINE_CHANNEL_ACCESS_TOKEN = originalEnv.token;
    }

    if (originalEnv.frontendUrl === undefined) {
        delete process.env.FRONTEND_PUBLIC_URL;
    } else {
        process.env.FRONTEND_PUBLIC_URL = originalEnv.frontendUrl;
    }
});

test('New bill notification must be marked Sent after successful LINE delivery', async () => {
    const calls = setupMock({ fetchOk: true });

    const result = await notifyNewBill(88001);

    assert.equal(result.success, true);
    assert.equal(result.status, 'Sent');
    assert.equal(result.billId, 88001);

    const pushCalls = calls.filter(c =>
        c.sql.startsWith('INSERT INTO notifications')
    );

    assert.equal(pushCalls.length, 1);
    assert.match(pushCalls[0].sql, /NotificationType/);
    assert.ok(pushCalls[0].params.includes('NEW_WATER_BILL'));

    const queueUpdate = calls.find(c =>
        c.sql.startsWith('UPDATE bill_notification_logs') &&
        c.sql.includes('NotificationSentAt')
    );

    assert.ok(queueUpdate);
    assert.ok(queueUpdate.params.includes('Sent'));
});

test('Resident without LINE account must be marked NotRequired', async () => {
    const calls = setupMock({
        residentUsers: []
    });

    const result = await notifyNewBill(88001);

    assert.equal(result.success, false);
    assert.equal(result.status, 'NotRequired');

    const notificationInsert = calls.find(c =>
        c.sql.startsWith('INSERT INTO notifications')
    );

    assert.ok(notificationInsert);
    assert.ok(notificationInsert.params.includes('Skipped'));

    const queueUpdate = calls.find(c =>
        c.sql.startsWith('UPDATE bill_notification_logs') &&
        c.sql.includes('NotificationSentAt')
    );

    assert.ok(queueUpdate);
    assert.ok(queueUpdate.params.includes('NotRequired'));
});

test('Failed LINE delivery must mark the new-bill queue as Failed', async () => {
    const calls = setupMock({
        fetchOk: false
    });

    const result = await notifyNewBill(88001);

    assert.equal(result.success, false);
    assert.equal(result.status, 'Failed');
    assert.match(result.error, /LINE API error \(400\)/);

    const notificationFailure = calls.find(c =>
        c.sql.startsWith('UPDATE notifications') &&
        c.sql.includes('ErrorMessage')
    );

    assert.ok(notificationFailure);
    assert.ok(notificationFailure.params.includes('Failed'));

    const queueUpdate = calls.find(c =>
        c.sql.startsWith('UPDATE bill_notification_logs') &&
        c.sql.includes('NotificationSentAt')
    );

    assert.ok(queueUpdate);
    assert.ok(queueUpdate.params.includes('Failed'));
});

test('Already processed new-bill notification must not be sent again', async () => {
    const calls = setupMock({
        claimAffectedRows: 0
    });

    const result = await notifyNewBill(88001);

    assert.equal(result.success, false);
    assert.equal(result.status, 'Skipped');

    assert.equal(calls.length, 1);

    assert.ok(
        calls[0].sql.startsWith('UPDATE bill_notification_logs')
    );
});

test('Stale Processing new-bill notification must be claimable for retry', async () => {
    const calls = setupMock({
        fetchOk: true
    });

    const result = await notifyNewBill(88001);

    assert.equal(result.status, 'Sent');

    const claim = calls[0];

    assert.match(
        claim.sql,
        /NotificationStatus = 'Processing'/
    );

    assert.match(
        claim.sql,
        /ProcessingAt < NOW\(\) - INTERVAL 10 MINUTE/
    );

    assert.match(
        claim.sql,
        /RetryCount < 3/
    );
});
