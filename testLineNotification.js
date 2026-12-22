
import { pool } from './src/config/db.js';
import {
    testAdminLineNotification
} from './src/services/notificationService.js';

try {
    console.log('Starting LINE notification test...');

    const results = await testAdminLineNotification();

    console.log('LINE TEST RESULTS:');
    console.table(results);

} catch (error) {
    console.error('LINE TEST ERROR:', error);

} finally {
    await pool.end();
    console.log('Database connection closed.');
}
