// src/controllers/customerController.js
// Business logic for the customers resource. Talks to TiDB via the pool
// and shapes responses/errors consistently for the frontend.

import { pool } from '../config/db.js';

const REQUIRED_FIELDS = ['CustomerCode', 'CustomerName', 'HouseNo', 'MeterNo', 'Phone', 'Status'];

function validatePayload(body) {
  const missing = REQUIRED_FIELDS.filter((field) => !body[field] || String(body[field]).trim() === '');
  return missing;
}

/** GET /customers */
export async function getAllCustomers(req, res, next) {
  try {
    const [rows] = await pool.query('SELECT * FROM customers ORDER BY CustomerID DESC');
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
}

/** GET /customers/:id */
export async function getCustomerById(req, res, next) {
  try {
    const { id } = req.params;
    const [rows] = await pool.query('SELECT * FROM customers WHERE CustomerID = ?', [id]);
    if (rows.length === 0) {
      return res.status(404).json({ message: `Customer with ID ${id} not found.` });
    }
    res.json({ data: rows[0] });
  } catch (err) {
    next(err);
  }
}

/** POST /customers */
export async function createCustomer(req, res, next) {
  try {
    const missing = validatePayload(req.body);
    if (missing.length) {
      return res.status(400).json({ message: `Missing required fields: ${missing.join(', ')}` });
    }

    const { CustomerCode, CustomerName, HouseNo, MeterNo, Phone, Status } = req.body;

    const [result] = await pool.query(
      `INSERT INTO customers (CustomerCode, CustomerName, HouseNo, MeterNo, Phone, Status)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [CustomerCode, CustomerName, HouseNo, MeterNo, Phone, Status]
    );

    const [rows] = await pool.query('SELECT * FROM customers WHERE CustomerID = ?', [result.insertId]);
    res.status(201).json({ data: rows[0] });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ message: 'Customer code or meter number already exists.' });
    }
    next(err);
  }
}

/** PUT /customers/:id */
export async function updateCustomer(req, res, next) {
  try {
    const { id } = req.params;
    const missing = validatePayload(req.body);
    if (missing.length) {
      return res.status(400).json({ message: `Missing required fields: ${missing.join(', ')}` });
    }

    const { CustomerCode, CustomerName, HouseNo, MeterNo, Phone, Status } = req.body;

    const [result] = await pool.query(
      `UPDATE customers
       SET CustomerCode = ?, CustomerName = ?, HouseNo = ?, MeterNo = ?, Phone = ?, Status = ?
       WHERE CustomerID = ?`,
      [CustomerCode, CustomerName, HouseNo, MeterNo, Phone, Status, id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: `Customer with ID ${id} not found.` });
    }

    const [rows] = await pool.query('SELECT * FROM customers WHERE CustomerID = ?', [id]);
    res.json({ data: rows[0] });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ message: 'Customer code or meter number already exists.' });
    }
    next(err);
  }
}

/** DELETE /customers/:id */
export async function deleteCustomer(req, res, next) {
  try {
    const { id } = req.params;
    const [result] = await pool.query('DELETE FROM customers WHERE CustomerID = ?', [id]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ message: `Customer with ID ${id} not found.` });
    }
    res.json({ message: 'Customer deleted successfully.' });
  } catch (err) {
    next(err);
  }
}
