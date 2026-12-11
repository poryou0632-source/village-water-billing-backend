
import { pool } from '../config/db.js';
import { randomBytes } from 'node:crypto';

// ============================================================
// CONFIGURATION
// ============================================================

const ALLOWED_STATUS = ['Active', 'Inactive'];
const REQUIRED_FIELDS = ['CustomerName', 'Status'];

// ============================================================
// VALIDATION
// ============================================================

function validatePayload(body = {}) {
  const errors = [];

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return ['Invalid request body'];
  }

  for (const field of REQUIRED_FIELDS) {
    if (
      body[field] === undefined ||
      body[field] === null ||
      String(body[field]).trim() === ''
    ) {
      errors.push(`${field} is required`);
    }
  }

  if (
    body.Status !== undefined &&
    !ALLOWED_STATUS.includes(String(body.Status).trim())
  ) {
    errors.push('Status must be Active or Inactive');
  }

  const limits = {
    CustomerName: 100,
    HouseNo: 20,
    Phone: 20
  };

  for (const [field, maxLength] of Object.entries(limits)) {
    if (
      body[field] !== undefined &&
      body[field] !== null &&
      String(body[field]).trim().length > maxLength
    ) {
      errors.push(`${field} must not exceed ${maxLength} characters`);
    }
  }

  return errors;
}

// ============================================================
// HELPER FUNCTIONS
// ============================================================

function normalizeOptional(value) {
  if (
    value === undefined ||
    value === null ||
    String(value).trim() === ''
  ) {
    return null;
  }

  return String(value).trim();
}

function validateCustomerId(id) {
  const value = String(id ?? '').trim();
  return /^[1-9]\d*$/.test(value) ? value : false;
}

// ============================================================
// CUSTOMER SELECT
// เลือกมิเตอร์ล่าสุดของลูกบ้าน
// ระบุคอลัมน์โดยตรง ไม่ดึง Address หรือคอลัมน์อื่นที่ไม่จำเป็น
// ============================================================


const CUSTOMER_SELECT = `
  SELECT
    c.CustomerID,
    c.CustomerCode,
    c.CustomerName,
    c.HouseNo,
    c.Phone,
    c.Status,
    c.CreatedAt,
    c.UpdatedAt,
    m.MeterID,
    m.InstallationDate,
    m.Status AS MeterStatus
  FROM customers c
  LEFT JOIN (
    SELECT
      CustomerID,
      MAX(MeterID) AS LatestMeterID
    FROM meters
    GROUP BY CustomerID
  ) latest
    ON latest.CustomerID = c.CustomerID
  LEFT JOIN meters m
    ON m.MeterID = latest.LatestMeterID
`;

// ============================================================
// LOCK CUSTOMER CODE SEQUENCES
// ต้องเรียกภายใน Transaction ก่อนจัดเรียงรหัส
// ล็อกทั้ง S และ H เพื่อป้องกันการจัดรหัสชนกัน
// ============================================================

async function lockCustomerCodeSequences(connection) {
  const [rows] = await connection.query(
    `
      SELECT Prefix, LastNumber
      FROM customer_code_sequences
      WHERE Prefix IN ('H', 'S')
      ORDER BY Prefix
      FOR UPDATE
    `
  );

  const prefixes = new Set(rows.map(row => row.Prefix));

  if (!prefixes.has('H') || !prefixes.has('S')) {
    throw new Error(
      'Customer code sequences H and S must be initialized first'
    );
  }
}

// ============================================================
// TEMPORARY CUSTOMER CODE
// ใช้หลีกเลี่ยง UNIQUE ชนกันระหว่างการจัดเรียงรหัสใหม่
// ============================================================

function generateTemporaryCode() {
  return `T${randomBytes(8).toString('hex')}`;
}

// ============================================================
// RESEQUENCE CUSTOMER CODES
//
// Active   => S001, S002, S003 ...
// Inactive => H001, H002, H003 ...
//
// เรียงตาม CustomerID จากน้อยไปมาก
// CustomerID จะไม่ถูกเปลี่ยน
//
// ต้องเรียกภายใน Transaction และหลัง lock sequence แล้วเท่านั้น
// ============================================================

async function resequenceCustomerCodes(connection) {
  const [customers] = await connection.query(
    `
      SELECT CustomerID, Status
      FROM customers
      ORDER BY CustomerID ASC
      FOR UPDATE
    `
  );

  const activeCustomers = customers.filter(
    customer => customer.Status === 'Active'
  );

  const inactiveCustomers = customers.filter(
    customer => customer.Status === 'Inactive'
  );

  // 1. เปลี่ยนรหัสทั้งหมดเป็นรหัสชั่วคราวก่อน
  // เพื่อป้องกันการชนกับ UNIQUE uq_customer_code

  for (const customer of customers) {
    await connection.query(
      `
        UPDATE customers
        SET CustomerCode = ?
        WHERE CustomerID = ?
      `,
      [generateTemporaryCode(), customer.CustomerID]
    );
  }

  // 2. จัดรหัสกลุ่ม Active ใหม่เป็น S001, S002 ...

  for (let index = 0; index < activeCustomers.length; index++) {
    const customer = activeCustomers[index];
    const customerCode = `S${String(index + 1).padStart(3, '0')}`;

    await connection.query(
      `
        UPDATE customers
        SET CustomerCode = ?
        WHERE CustomerID = ?
      `,
      [customerCode, customer.CustomerID]
    );
  }

  // 3. จัดรหัสกลุ่ม Inactive ใหม่เป็น H001, H002 ...

  for (let index = 0; index < inactiveCustomers.length; index++) {
    const customer = inactiveCustomers[index];
    const customerCode = `H${String(index + 1).padStart(3, '0')}`;

    await connection.query(
      `
        UPDATE customers
        SET CustomerCode = ?
        WHERE CustomerID = ?
      `,
      [customerCode, customer.CustomerID]
    );
  }

  // 4. ปรับตัวนับให้ตรงกับจำนวนลูกบ้านปัจจุบัน
  // LastNumber จะเท่ากับเลขสูงสุดของแต่ละกลุ่ม

  await connection.query(
    `
      UPDATE customer_code_sequences
      SET LastNumber = CASE
        WHEN Prefix = 'S' THEN ?
        WHEN Prefix = 'H' THEN ?
        ELSE LastNumber
      END
      WHERE Prefix IN ('S', 'H')
    `,
    [activeCustomers.length, inactiveCustomers.length]
  );

  return {
    activeCount: activeCustomers.length,
    inactiveCount: inactiveCustomers.length
  };
}

// ============================================================
// GET CUSTOMER RECORD
// ============================================================

async function getCustomerRecord(connection, id) {
  const [rows] = await connection.query(
    `
      ${CUSTOMER_SELECT}
      WHERE c.CustomerID = ?
    `,
    [id]
  );

  return rows[0] || null;
}

// ============================================================
// GET ALL CUSTOMERS
// GET /customers
// ============================================================

export async function getAllCustomers(req, res, next) {
  try {
    const [rows] = await pool.query(`
      ${CUSTOMER_SELECT}
      ORDER BY c.CustomerID DESC
    `);

    res.json({
      data: rows
    });
  } catch (err) {
    next(err);
  }
}

// ============================================================
// GET CUSTOMER BY ID
// GET /customers/:id
// ============================================================

export async function getCustomerById(req, res, next) {
  try {
    const id = validateCustomerId(req.params.id);

    if (!id) {
      return res.status(400).json({
        message: 'Invalid Customer ID'
      });
    }

    const customer = await getCustomerRecord(pool, id);

    if (!customer) {
      return res.status(404).json({
        message: 'Customer not found'
      });
    }

    res.json({
      data: customer
    });
  } catch (err) {
    next(err);
  }
}

// ============================================================
// CREATE CUSTOMER + AUTO CREATE METER
// POST /customers
//
// ไม่รับ CustomerCode จาก Frontend
// ระบบสร้างรหัสให้อัตโนมัติ
// ============================================================

export async function createCustomer(req, res, next) {
  let connection;

  try {
    const errors = validatePayload(req.body);

    if (errors.length) {
      return res.status(400).json({
        message: 'Invalid customer information',
        errors
      });
    }

    const CustomerName = String(req.body.CustomerName).trim();
    const HouseNo = normalizeOptional(req.body.HouseNo);
    const Phone = normalizeOptional(req.body.Phone);
    const Status = String(req.body.Status).trim();

    connection = await pool.getConnection();
    await connection.beginTransaction();

    // 1. ล็อกตัวนับทั้งสองกลุ่ม
    await lockCustomerCodeSequences(connection);

    // 2. เพิ่มลูกบ้านด้วยรหัสชั่วคราวก่อน
    const temporaryCode = generateTemporaryCode();

    const [customerResult] = await connection.query(
      `
        INSERT INTO customers (
          CustomerCode,
          CustomerName,
          HouseNo,
          Phone,
          Status
        )
        VALUES (?, ?, ?, ?, ?)
      `,
      [
        temporaryCode,
        CustomerName,
        HouseNo,
        Phone,
        Status
      ]
    );

    const customerID = customerResult.insertId;

    // 3. สร้างมิเตอร์อัตโนมัติ
    await connection.query(
      `
        INSERT INTO meters (
          CustomerID,
          InstallationDate,
          Status
        )
        VALUES (?, NULL, ?)
      `,
      [customerID, Status]
    );

    // 4. จัดรหัสทั้งสองกลุ่มใหม่
    await resequenceCustomerCodes(connection);

    // 5. อ่านข้อมูลล่าสุดหลังจัดรหัสแล้ว
    const customer = await getCustomerRecord(
      connection,
      customerID
    );

    await connection.commit();

    res.status(201).json({
      message: 'Customer and meter created successfully',
      data: customer
    });

  } catch (err) {
    if (connection) {
      await connection.rollback().catch(() => {});
    }

    if (err.code === 'ER_DUP_ENTRY' || err.errno === 1062) {
      return res.status(409).json({
        message: 'Duplicate customer information'
      });
    }

    next(err);

  } finally {
    if (connection) {
      connection.release();
    }
  }
}

// ============================================================
// UPDATE CUSTOMER
// PUT /customers/:id
//
// ถ้าเปลี่ยนสถานะ:
// - อัปเดตสถานะลูกบ้าน
// - ปรับสถานะมิเตอร์
// - จัดเรียง CustomerCode ทั้งสองกลุ่มใหม่
//
// CustomerID ไม่เปลี่ยน
// ============================================================

export async function updateCustomer(req, res, next) {
  let connection;

  try {
    const id = validateCustomerId(req.params.id);

    if (!id) {
      return res.status(400).json({
        message: 'Invalid Customer ID'
      });
    }

    const errors = validatePayload(req.body);

    if (errors.length) {
      return res.status(400).json({
        message: 'Invalid customer information',
        errors
      });
    }

    const CustomerName = String(req.body.CustomerName).trim();
    const HouseNo = normalizeOptional(req.body.HouseNo);
    const Phone = normalizeOptional(req.body.Phone);
    const NewStatus = String(req.body.Status).trim();

    connection = await pool.getConnection();
    await connection.beginTransaction();

    // 1. ล็อกตัวนับทั้งสองกลุ่มก่อน
    await lockCustomerCodeSequences(connection);

    // 2. ล็อกข้อมูลลูกบ้าน
    const [customers] = await connection.query(
      `
        SELECT CustomerID, CustomerCode, Status
        FROM customers
        WHERE CustomerID = ?
        FOR UPDATE
      `,
      [id]
    );

    if (!customers.length) {
      await connection.rollback();

      return res.status(404).json({
        message: 'Customer not found'
      });
    }

    const currentCustomer = customers[0];
    const oldStatus = currentCustomer.Status;

    // 3. อัปเดตข้อมูลลูกบ้าน
    // ไม่รับ CustomerCode จาก Frontend และไม่แก้รหัสตรงนี้

    await connection.query(
      `
        UPDATE customers
        SET
          CustomerName = ?,
          HouseNo = ?,
          Phone = ?,
          Status = ?
        WHERE CustomerID = ?
      `,
      [
        CustomerName,
        HouseNo,
        Phone,
        NewStatus,
        id
      ]
    );

    // 4. ปรับสถานะมิเตอร์เมื่อสถานะลูกบ้านเปลี่ยน

    if (oldStatus !== NewStatus) {
      if (NewStatus === 'Inactive') {
        // ปิดมิเตอร์ที่ Active ทั้งหมดของลูกบ้าน

        await connection.query(
          `
            UPDATE meters
            SET Status = 'Inactive'
            WHERE CustomerID = ?
              AND Status = 'Active'
          `,
          [id]
        );

      } else {
        // เปิดใช้งานเฉพาะมิเตอร์ล่าสุด

        const [latestMeters] = await connection.query(
          `
            SELECT MeterID
            FROM meters
            WHERE CustomerID = ?
            ORDER BY MeterID DESC
            LIMIT 1
            FOR UPDATE
          `,
          [id]
        );

        // ปิดมิเตอร์ Active เดิมก่อน

        await connection.query(
          `
            UPDATE meters
            SET Status = 'Inactive'
            WHERE CustomerID = ?
              AND Status = 'Active'
          `,
          [id]
        );

        if (latestMeters.length) {
          await connection.query(
            `
              UPDATE meters
              SET Status = 'Active'
              WHERE MeterID = ?
            `,
            [latestMeters[0].MeterID]
          );
        }
      }

      // 5. เปลี่ยนสถานะแล้ว จัดเรียงรหัสทั้งสองกลุ่มใหม่

      await resequenceCustomerCodes(connection);
    }

    // 6. อ่านข้อมูลล่าสุด

    const customer = await getCustomerRecord(
      connection,
      id
    );

    await connection.commit();

    res.json({
      message: 'Customer updated successfully',
      data: customer
    });

  } catch (err) {
    if (connection) {
      await connection.rollback().catch(() => {});
    }

    if (err.code === 'ER_DUP_ENTRY' || err.errno === 1062) {
      return res.status(409).json({
        message: 'Duplicate customer information'
      });
    }

    next(err);

  } finally {
    if (connection) {
      connection.release();
    }
  }
}

// ============================================================
// DELETE CUSTOMER (SOFT DELETE)
// DELETE /customers/:id
//
// เปลี่ยนสถานะเป็น Inactive
// ไม่ลบข้อมูลลูกบ้านจริง
// จัดเรียงรหัสทั้งสองกลุ่มใหม่
// ============================================================

export async function deleteCustomer(req, res, next) {
  let connection;

  try {
    const id = validateCustomerId(req.params.id);

    if (!id) {
      return res.status(400).json({
        message: 'Invalid Customer ID'
      });
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();

    // 1. ล็อกตัวนับทั้งสองกลุ่ม
    await lockCustomerCodeSequences(connection);

    // 2. ล็อกข้อมูลลูกบ้าน
    const [customers] = await connection.query(
      `
        SELECT CustomerID, CustomerCode, Status
        FROM customers
        WHERE CustomerID = ?
        FOR UPDATE
      `,
      [id]
    );

    if (!customers.length) {
      await connection.rollback();

      return res.status(404).json({
        message: 'Customer not found'
      });
    }

    // 3. Soft delete โดยเปลี่ยนสถานะเป็น Inactive

    await connection.query(
      `
        UPDATE customers
        SET Status = 'Inactive'
        WHERE CustomerID = ?
      `,
      [id]
    );

    // 4. ปิดมิเตอร์ที่ยัง Active

    await connection.query(
      `
        UPDATE meters
        SET Status = 'Inactive'
        WHERE CustomerID = ?
          AND Status = 'Active'
      `,
      [id]
    );

    // 5. จัดเรียงรหัสทั้งสองกลุ่มใหม่

    await resequenceCustomerCodes(connection);

    // 6. อ่านข้อมูลล่าสุด

    const customer = await getCustomerRecord(
      connection,
      id
    );

    await connection.commit();

    res.json({
      message: 'Customer deactivated successfully',
      data: customer
    });

  } catch (err) {
    if (connection) {
      await connection.rollback().catch(() => {});
    }

    if (err.code === 'ER_DUP_ENTRY' || err.errno === 1062) {
      return res.status(409).json({
        message: 'Duplicate customer information'
      });
    }

    next(err);

  } finally {
    if (connection) {
      connection.release();
    }
  }
}
