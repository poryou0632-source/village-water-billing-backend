
// src/controllers/customerController.js
// Business logic for the customers resource.
// TiDB: customers + meters

import { pool } from '../config/db.js';

// ============================================================
// VALIDATION
// ============================================================

const REQUIRED_FIELDS = [
  'CustomerCode',
  'CustomerName',
  'Status'
];

function validatePayload(body = {}) {
  const missing = REQUIRED_FIELDS.filter(
    (field) =>
      body[field] === undefined ||
      body[field] === null ||
      String(body[field]).trim() === ''
  );

  if (
    body.Status &&
    !['Active', 'Inactive'].includes(String(body.Status).trim())
  ) {
    missing.push('Status (must be Active or Inactive)');
  }

  return missing;
}

// แปลงช่องว่างให้เป็น NULL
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

// ============================================================
// GET ALL CUSTOMERS
// ============================================================

/** GET /customers */
export async function getAllCustomers(req, res, next) {
  try {
    const [rows] = await pool.query(`
      SELECT
        c.*,
        m.MeterID,
        m.InstallationDate,
        m.Status AS MeterStatus
      FROM customers c
      LEFT JOIN meters m
        ON c.CustomerID = m.CustomerID
      ORDER BY c.CustomerID DESC
    `);

    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
}

// ============================================================
// GET CUSTOMER BY ID
// ============================================================

/** GET /customers/:id */
export async function getCustomerById(req, res, next) {
  try {
    const { id } = req.params;

    const [rows] = await pool.query(
      `
      SELECT
        c.*,
        m.MeterID,
        m.InstallationDate,
        m.Status AS MeterStatus
      FROM customers c
      LEFT JOIN meters m
        ON c.CustomerID = m.CustomerID
      WHERE c.CustomerID = ?
      `,
      [id]
    );

    if (rows.length === 0) {
      return res.status(404).json({
        message: `Customer with ID ${id} not found.`
      });
    }

    res.json({ data: rows[0] });
  } catch (err) {
    next(err);
  }
}

// ============================================================
// CREATE CUSTOMER + AUTO CREATE METER
// ============================================================

/** POST /customers */
export async function createCustomer(req, res, next) {
  let connection;

  try {
    const missing = validatePayload(req.body);

    if (missing.length) {
      return res.status(400).json({
        message: `Missing or invalid fields: ${missing.join(', ')}`
      });
    }

    const CustomerCode = String(req.body.CustomerCode).trim();
    const CustomerName = String(req.body.CustomerName).trim();
    const HouseNo = normalizeOptional(req.body.HouseNo);
    const Phone = normalizeOptional(req.body.Phone);
    const Address = normalizeOptional(req.body.Address);
    const Status = String(req.body.Status).trim();

    connection = await pool.getConnection();

    await connection.beginTransaction();

    // 1. เพิ่มข้อมูลลูกบ้าน
    const [customerResult] = await connection.query(
      `
      INSERT INTO customers
      (
        CustomerCode,
        CustomerName,
        HouseNo,
        Phone,
        Address,
        Status
      )
      VALUES (?, ?, ?, ?, ?, ?)
      `,
      [
        CustomerCode,
        CustomerName,
        HouseNo,
        Phone,
        Address,
        Status
      ]
    );

    const customerID = customerResult.insertId;

    // 2. สร้างข้อมูลมิเตอร์อัตโนมัติ
    // MeterID จะถูกสร้างโดย AUTO_INCREMENT
    const [meterResult] = await connection.query(
      `
      INSERT INTO meters
      (
        CustomerID,
        InstallationDate,
        Status
      )
      VALUES (?, NULL, 'Active')
      `,
      [customerID]
    );

    const meterID = meterResult.insertId;

    // 3. อ่านข้อมูลลูกบ้านที่เพิ่งสร้าง
    const [customerRows] = await connection.query(
      `
      SELECT *
      FROM customers
      WHERE CustomerID = ?
      `,
      [customerID]
    );

    // 4. อ่านข้อมูลมิเตอร์ที่เพิ่งสร้าง
    const [meterRows] = await connection.query(
      `
      SELECT *
      FROM meters
      WHERE MeterID = ?
      `,
      [meterID]
    );

    // 5. ยืนยัน Transaction
    await connection.commit();

    res.status(201).json({
      message: 'Customer and meter created successfully.',
      data: {
        ...customerRows[0],
        MeterID: meterRows[0].MeterID,
        InstallationDate: meterRows[0].InstallationDate,
        MeterStatus: meterRows[0].Status
      }
    });

  } catch (err) {
    if (connection) {
      await connection.rollback().catch(() => {});
    }

    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({
        message: 'Customer code already exists.'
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
// ============================================================

/** PUT /customers/:id */
export async function updateCustomer(req, res, next) {
  try {
    const { id } = req.params;

    const missing = validatePayload(req.body);

    if (missing.length) {
      return res.status(400).json({
        message: `Missing or invalid fields: ${missing.join(', ')}`
      });
    }

    const CustomerCode = String(req.body.CustomerCode).trim();
    const CustomerName = String(req.body.CustomerName).trim();
    const HouseNo = normalizeOptional(req.body.HouseNo);
    const Phone = normalizeOptional(req.body.Phone);
    const Address = normalizeOptional(req.body.Address);
    const Status = String(req.body.Status).trim();

    const [result] = await pool.query(
      `
      UPDATE customers
      SET
        CustomerCode = ?,
        CustomerName = ?,
        HouseNo = ?,
        Phone = ?,
        Address = ?,
        Status = ?
      WHERE CustomerID = ?
      `,
      [
        CustomerCode,
        CustomerName,
        HouseNo,
        Phone,
        Address,
        Status,
        id
      ]
    );

    if (result.affectedRows === 0) {
      const [existing] = await pool.query(
        'SELECT CustomerID FROM customers WHERE CustomerID = ?',
        [id]
      );

      if (!existing.length) {
        return res.status(404).json({
          message: `Customer with ID ${id} not found.`
        });
      }
    }

    const [rows] = await pool.query(
      `
      SELECT
        c.*,
        m.MeterID,
        m.InstallationDate,
        m.Status AS MeterStatus
      FROM customers c
      LEFT JOIN meters m
        ON c.CustomerID = m.CustomerID
      WHERE c.CustomerID = ?
      `,
      [id]
    );

    res.json({
      message: 'Customer updated successfully.',
      data: rows[0]
    });

  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({
        message: 'Customer code already exists.'
      });
    }

    next(err);
  }
}

// ============================================================
// DELETE CUSTOMER
// ============================================================

/** DELETE /customers/:id */
export async function deleteCustomer(req, res, next) {
  try {
    const { id } = req.params;

    const [result] = await pool.query(
      'DELETE FROM customers WHERE CustomerID = ?',
      [id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({
        message: `Customer with ID ${id} not found.`
      });
    }

    res.json({
      message: 'Customer deleted successfully.'
    });

  } catch (err) {
    next(err);
  }
}
