
import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import { pool } from "../src/config/db.js";

dotenv.config();

async function createAdmin() {
    const username = process.env.INITIAL_ADMIN_USERNAME;
    const password = process.env.INITIAL_ADMIN_PASSWORD;

    if (!username || !password) {
        throw new Error(
            "กรุณากำหนด INITIAL_ADMIN_USERNAME และ INITIAL_ADMIN_PASSWORD ใน .env"
        );
    }

    if (username.length > 50 || password.length < 12) {
        throw new Error(
            "Username ต้องไม่เกิน 50 ตัวอักษร และรหัสผ่านต้องมีอย่างน้อย 12 ตัวอักษร"
        );
    }

    // ตรวจสอบว่ามี Admin อยู่แล้วหรือไม่
    const [admins] = await pool.execute(
        `SELECT UserID FROM users WHERE Role = 'Admin' LIMIT 1`
    );

    if (admins.length > 0) {
        throw new Error(
            "มีบัญชี Admin อยู่แล้ว ยกเลิกการสร้างบัญชีใหม่"
        );
    }

    // ป้องกัน Username ซ้ำกับผู้ใช้ทุกบทบาท
    const [existing] = await pool.execute(
        `SELECT UserID FROM users WHERE Username = ? LIMIT 1`,
        [username]
    );

    if (existing.length > 0) {
        throw new Error(
            "Username นี้ถูกใช้งานแล้ว กรุณาเลือก Username อื่น"
        );
    }

    // เข้ารหัสรหัสผ่านก่อนบันทึก
    const passwordHash = await bcrypt.hash(password, 12);

    // Admin ไม่ผูกกับ CustomerID ของลูกบ้าน
    const [result] = await pool.execute(
        `INSERT INTO users
            (CustomerID, Username, PasswordHash, Role, Status)
         VALUES (NULL, ?, ?, 'Admin', 'Active')`,
        [username, passwordHash]
    );

    console.log("สร้างบัญชี Admin สำเร็จ");
    console.log(`UserID: ${result.insertId}`);
    console.log(`Username: ${username}`);
    console.log("Role: Admin");
    console.log("Password: ไม่แสดงเพื่อความปลอดภัย");
}

try {
    await createAdmin();
} catch (error) {
    console.error("สร้าง Admin ไม่สำเร็จ:", error.message);
    process.exitCode = 1;
} finally {
    await pool.end();
}
