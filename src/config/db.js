// src/config/db.js
// TiDB Cloud connection pool (mysql2/promise).
// TiDB Cloud requires TLS; Node's default trusted CA store works fine
// because TiDB Cloud's certificate is signed by a public CA.

import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

const requiredEnvVars = ['DB_HOST', 'DB_PORT', 'DB_USERNAME', 'DB_PASSWORD', 'DB_DATABASE'];
const missing = requiredEnvVars.filter((key) => !process.env[key]);
if (missing.length) {
  throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
}

export const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_DATABASE,
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  ssl: {
    minVersion: 'TLSv1.2',
    rejectUnauthorized: true
  },
  timezone: "+07:00"
});

export async function testConnection() {
  const conn = await pool.getConnection();

  try {
    const [rows] = await conn.query(`
      SELECT
        @@global.time_zone AS GlobalTimeZone,
        @@session.time_zone AS SessionTimeZone,
        NOW(6) AS ThaiTime,
        UTC_TIMESTAMP(6) AS UTCTime,
        TIMEDIFF(
          NOW(6),
          UTC_TIMESTAMP(6)
        ) AS TimeDifference
    `);

    console.log("Database Time Zone Check:", rows[0]);

    return true;
  } finally {
    conn.release();
  }
}
