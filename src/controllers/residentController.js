import {
    getResidentDashboardData,
    getResidentBills as fetchResidentBills,
    getResidentBillDetail as fetchResidentBillDetail,
    getResidentPaymentHistory,
    createResidentPaymentDraft,
    finalizeResidentPayment,
    deleteResidentPaymentDraft,
    getResidentUsageHistory,
    getResidentUsageImage,
    getResidentProfile,
    updateResidentProfile
} from "../services/residentService.js";

import {
    uploadPaymentSlipToGoogleDrive,
    deletePaymentSlipFromGoogleDrive,
    getMeterImageFromGoogleDrive
} from "../services/googleDriveService.js";


// ========================================
// HELPER
// ========================================

function getCustomerID(req) {
    const customerID = Number(req.user?.CustomerID);

    if (
        !Number.isInteger(customerID) ||
        customerID <= 0
    ) {
        return null;
    }

    return customerID;
}


// ========================================
// GET /api/resident/profile
// ดึงข้อมูลบัญชีลูกบ้าน
// ========================================

export async function getResidentProfileController(req, res, next) {
    try {
        const customerID = getCustomerID(req);

        if (!customerID) {
            return res.status(403).json({
                success: false,
                message: "บัญชีนี้ยังไม่ได้เชื่อมโยงกับข้อมูลผู้ใช้น้ำ"
            });
        }

        const profile = await getResidentProfile(customerID);

        if (!profile) {
            return res.status(404).json({
                success: false,
                message: "ไม่พบข้อมูลบัญชีลูกบ้าน"
            });
        }

        return res.status(200).json({
            success: true,
            data: profile
        });

    } catch (err) {
        next(err);
    }
}


// ========================================
// PUT /api/resident/profile
// แก้ไขข้อมูลบัญชีลูกบ้าน
// ========================================

export async function updateResidentProfileController(req, res, next) {
    try {
        const customerID = getCustomerID(req);

        if (!customerID) {
            return res.status(403).json({
                success: false,
                message: "บัญชีนี้ยังไม่ได้เชื่อมโยงกับข้อมูลผู้ใช้น้ำ"
            });
        }

        const {
            CustomerName,
            HouseNo,
            Phone
        } = req.body ?? {};

        const updatedProfile = await updateResidentProfile(
            customerID,
            {
                CustomerName,
                HouseNo,
                Phone
            }
        );

        return res.status(200).json({
            success: true,
            message: "บันทึกข้อมูลส่วนตัวเรียบร้อยแล้ว",
            data: updatedProfile
        });

    } catch (err) {
        const clientErrors = [
            "รหัสลูกบ้านไม่ถูกต้อง",
            "กรุณากรอกชื่อ-นามสกุล",
            "กรุณากรอกบ้านเลขที่",
            "กรุณากรอกเบอร์โทรศัพท์",
            "รูปแบบเบอร์โทรศัพท์ไม่ถูกต้อง",
            "ไม่พบข้อมูลบัญชีลูกบ้าน"
        ];

        if (clientErrors.includes(err.message)) {
            return res.status(400).json({
                success: false,
                message: err.message
            });
        }

        next(err);
    }
}


// ========================================
// GET /api/resident/dashboard
// ========================================

export async function getResidentDashboard(req, res, next) {
    try {
        const customerID = getCustomerID(req);

        if (!customerID) {
            return res.status(403).json({
                message: "บัญชีนี้ยังไม่ได้เชื่อมโยงกับข้อมูลผู้ใช้น้ำ"
            });
        }

        const data = await getResidentDashboardData(customerID);

        return res.json({
            success: true,
            data
        });

    } catch (err) {
        next(err);
    }
}


// ========================================
// GET /api/resident/bills
// ========================================

export async function getResidentBills(req, res, next) {
    try {
        const customerID = getCustomerID(req);

        if (!customerID) {
            return res.status(403).json({
                message: "ไม่พบข้อมูลผู้ใช้น้ำของบัญชีนี้"
            });
        }

        const bills = await fetchResidentBills(customerID);

        return res.json({
            success: true,
            count: bills.length,
            data: bills
        });

    } catch (err) {
        next(err);
    }
}


// ========================================
// GET /api/resident/bills/:billId
// ========================================

export async function getResidentBillDetail(req, res, next) {
    try {
        const customerID = getCustomerID(req);
        const billID = Number(req.params.billId);

        if (!customerID) {
            return res.status(403).json({
                message: "ไม่พบข้อมูลผู้ใช้น้ำของบัญชีนี้"
            });
        }

        if (
            !Number.isInteger(billID) ||
            billID <= 0
        ) {
            return res.status(400).json({
                message: "รหัสบิลไม่ถูกต้อง"
            });
        }

        const bill = await fetchResidentBillDetail(
            customerID,
            billID
        );

        if (!bill) {
            return res.status(404).json({
                message: "ไม่พบใบแจ้งหนี้นี้"
            });
        }

        return res.json({
            success: true,
            data: bill
        });

    } catch (err) {
        next(err);
    }
}


// ========================================
// GET /api/resident/payments
// ========================================

export async function getResidentPayments(req, res, next) {
    try {
        const customerID = getCustomerID(req);

        if (!customerID) {
            return res.status(403).json({
                message: "ไม่พบข้อมูลผู้ใช้น้ำของบัญชีนี้"
            });
        }

        const payments = await getResidentPaymentHistory(
            customerID
        );

        return res.json({
            success: true,
            count: payments.length,
            data: payments
        });

    } catch (err) {
        next(err);
    }
}


// ========================================
// GET /api/resident/usage
//
// ประวัติการใช้น้ำของลูกบ้าน
// แสดงเฉพาะ Reading ที่ Confirmed
// ========================================

export async function getResidentUsage(req, res, next) {
    try {
        const customerID = getCustomerID(req);

        if (!customerID) {
            return res.status(403).json({
                success: false,
                message: "ไม่พบข้อมูลผู้ใช้น้ำของบัญชีนี้"
            });
        }

        const usageHistory = await getResidentUsageHistory(
            customerID
        );

        return res.status(200).json({
            success: true,
            count: usageHistory.length,
            data: usageHistory
        });

    } catch (err) {
        next(err);
    }
}


// ========================================
// GET /api/resident/usage/:readingId/image
//
// เปิดดูรูปมิเตอร์ที่เจ้าหน้าที่เลือก
// และตรวจสอบยืนยันแล้ว
// ========================================

export async function getResidentUsageImageController(
    req,
    res,
    next
) {
    try {
        const customerID = getCustomerID(req);
        const readingID = Number(req.params.readingId);

        if (!customerID) {
            return res.status(403).json({
                success: false,
                message: "ไม่พบข้อมูลผู้ใช้น้ำของบัญชีนี้"
            });
        }

        if (
            !Number.isInteger(readingID) ||
            readingID <= 0
        ) {
            return res.status(400).json({
                success: false,
                message: "รหัสประวัติการใช้น้ำไม่ถูกต้อง"
            });
        }

        // ตรวจสอบสิทธิ์และสถานะรูปจาก Service
        const imageRecord = await getResidentUsageImage(
            customerID,
            readingID
        );

        if (!imageRecord?.GoogleDriveFileID) {
            return res.status(404).json({
                success: false,
                message: "ไม่พบรูปมิเตอร์ที่เจ้าหน้าที่ตรวจสอบและยืนยันแล้ว"
            });
        }

        // ดึงรูปจาก Google Drive
        const image = await getMeterImageFromGoogleDrive(
            imageRecord.GoogleDriveFileID
        );

        if (!image?.buffer) {
            return res.status(404).json({
                success: false,
                message: "ไม่สามารถเปิดรูปมิเตอร์ได้"
            });
        }

        res.setHeader(
            "Content-Type",
            image.mimeType || "image/jpeg"
        );

        res.setHeader(
            "Content-Length",
            image.buffer.length
        );

        res.setHeader(
            "Cache-Control",
            "private, no-store"
        );

        res.setHeader(
            "X-Content-Type-Options",
            "nosniff"
        );

        return res.status(200).send(image.buffer);

    } catch (err) {
        next(err);
    }
}


// ========================================
// POST /api/resident/payments
//
// ขั้นตอน:
// 1. ตรวจสอบข้อมูลและไฟล์
// 2. สร้างรายการ Pending เพื่อรับ PaymentID
// 3. อัปโหลดสลิปไป Google Drive
// 4. บันทึก GoogleDriveFileID
// 5. เปลี่ยนบิลเป็น PendingVerification
// 6. หากไม่สำเร็จ ให้พยายาม Cleanup
// ========================================

export async function submitResidentPayment(req, res, next) {
    const customerID = getCustomerID(req);

    let paymentDraft = null;
    let uploadedFile = null;
    let finalized = false;

    try {
        // ------------------------------------
        // 1. ตรวจสอบบัญชี
        // ------------------------------------

        if (!customerID) {
            return res.status(403).json({
                success: false,
                message: "ไม่พบข้อมูลผู้ใช้น้ำของบัญชีนี้"
            });
        }

        // ------------------------------------
        // 2. ตรวจสอบไฟล์สลิป
        // ------------------------------------

        if (!req.file) {
            return res.status(400).json({
                success: false,
                message: "กรุณาแนบหลักฐานการชำระเงิน"
            });
        }

        const allowedImageTypes = [
            "image/jpeg",
            "image/png",
            "image/webp"
        ];

        if (!allowedImageTypes.includes(req.file.mimetype)) {
            return res.status(400).json({
                success: false,
                message: "รองรับเฉพาะไฟล์ JPG, PNG และ WebP"
            });
        }

        if (
            !req.file.size ||
            req.file.size > 5 * 1024 * 1024
        ) {
            return res.status(400).json({
                success: false,
                message: "ขนาดรูปสลิปต้องไม่เกิน 5 MB"
            });
        }

        // ------------------------------------
        // 3. สร้างรายการ Pending
        // ------------------------------------

        paymentDraft = await createResidentPaymentDraft(
            customerID,
            req.body
        );

        // ------------------------------------
        // 4. อัปโหลดสลิปไป Google Drive
        // ------------------------------------

        uploadedFile = await uploadPaymentSlipToGoogleDrive({
            imageBuffer: req.file.buffer,
            fileName: req.file.originalname,
            mimeType: req.file.mimetype,

            paymentID: paymentDraft.PaymentID,
            billID: paymentDraft.BillID,
            customerID: paymentDraft.CustomerID,

            billingMonth: paymentDraft.BillingMonth,
            customerName: paymentDraft.CustomerName,
            customerCode: paymentDraft.CustomerCode,
            houseNo: paymentDraft.HouseNo
        });

        if (!uploadedFile?.fileId) {
            throw new Error(
                "Google Drive ไม่ส่ง File ID กลับมา"
            );
        }

        // ------------------------------------
        // 5. บันทึก File ID และเปลี่ยนสถานะบิล
        // ------------------------------------

        const result = await finalizeResidentPayment(
            customerID,
            paymentDraft.PaymentID,
            uploadedFile.fileId
        );

        finalized = true;

        // ------------------------------------
        // 6. ส่งผลลัพธ์กลับ Frontend
        // ------------------------------------

        return res.status(201).json({
            success: true,
            message: result.Message,
            data: {
                ...result,
                GoogleDriveFileID: uploadedFile.fileId,
                FileName: uploadedFile.fileName,
                Storage: uploadedFile.storage
            }
        });

    } catch (err) {

        // ------------------------------------
        // 7. Cleanup เมื่อกระบวนการไม่สำเร็จ
        // ------------------------------------

        if (paymentDraft && !finalized) {
            try {
                const deleted = await deleteResidentPaymentDraft(
                    customerID,
                    paymentDraft.PaymentID
                );

                if (deleted) {
                    console.log(
                        "Payment draft deleted:",
                        paymentDraft.PaymentID
                    );

                    if (uploadedFile?.fileId) {
                        try {
                            await deletePaymentSlipFromGoogleDrive({
                                fileId: uploadedFile.fileId,
                                paymentID: paymentDraft.PaymentID
                            });

                            console.log(
                                "Payment slip deleted from Google Drive:",
                                paymentDraft.PaymentID
                            );

                        } catch (driveCleanupError) {
                            console.error(
                                "Google Drive cleanup failed:",
                                driveCleanupError
                            );
                        }
                    }

                } else {
                    console.warn(
                        "Payment draft was not deleted. " +
                        "Google Drive file was retained for safety:",
                        paymentDraft.PaymentID
                    );
                }

            } catch (cleanupError) {
                console.error(
                    "Payment cleanup failed:",
                    cleanupError
                );
            }
        }

        // ------------------------------------
        // 8. จัดการข้อผิดพลาดจากข้อมูลผู้ใช้
        // ------------------------------------

        const clientErrors = [
            "รหัสบิลไม่ถูกต้อง",
            "จำนวนเงินไม่ถูกต้อง",
            "ไม่พบบิลนี้ หรือคุณไม่มีสิทธิ์เข้าถึงบิล",
            "บิลนี้ไม่อยู่ในสถานะที่สามารถแจ้งชำระเงินได้",
            "จำนวนเงินที่แจ้งชำระไม่ตรงกับยอดในใบแจ้งหนี้",
            "บิลนี้มีรายการชำระเงินอยู่แล้ว"
        ];

        if (clientErrors.includes(err.message)) {
            return res.status(400).json({
                success: false,
                message: err.message
            });
        }

        next(err);
    }
}