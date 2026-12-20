import { backfillMissingPublicTokens } from "./src/services/billingService.js";
import { pool } from "./src/config/db.js";

try {
    const result = await backfillMissingPublicTokens();

    console.log("Backfill result:", result);
} catch (error) {
    console.error("Backfill failed:", error);
    process.exitCode = 1;
} finally {
    await pool.end();
}