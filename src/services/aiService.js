// src/services/aiService.js

import { createWorker, PSM } from "tesseract.js";
import sharp from "sharp";

// =========================================================
// OCR Configuration
// =========================================================

// Confidence ขั้นต่ำที่ระบบยอมรับ
const OCR_MIN_CONFIDENCE = 70;

// เลขมิเตอร์สูงสุดที่ระบบยอมรับ
const OCR_MAX_READING = 99999999;

// จำนวนหลักสูงสุด
const OCR_MAX_DIGITS = 8;

// =========================================================
// Tesseract Worker
// =========================================================

let workerPromise = null;

async function getOCRWorker() {

    if (!workerPromise) {

        workerPromise =
            createWorker("eng", 1, {

                logger: (message) => {

                    if (
                        message.status ===
                        "recognizing text"
                    ) {

                        const progress =
                            Math.round(
                                message.progress * 100
                            );

                        console.log(
                            `OCR Progress: ${progress}%`
                        );
                    }
                }

            }).then(async (worker) => {

                await worker.setParameters({

                    // อ่านเฉพาะตัวเลข
                    tessedit_char_whitelist:
                        "0123456789",

                    // ตัวเลขเรียงเป็นบรรทัดเดียว
                    tessedit_pageseg_mode:
                        PSM.SINGLE_LINE,

                    preserve_interword_spaces:
                        "0",

                    user_defined_dpi:
                        "300"
                });

                return worker;
            });
    }

    return workerPromise;
}

// =========================================================
// Image Quality
// =========================================================
//
// ไม่ใช้ sharpness ของ Sharp เป็นตัวตัดสิน Blur
// เพราะภาพจริงของเรามี sharpness ประมาณ 0.95
// แต่ภาพไม่ได้เบลอจริง
//
// =========================================================

async function detectImageQuality(imageBuffer) {

    try {

        const metadata =
            await sharp(imageBuffer)
                .metadata();

        const width =
            metadata.width || 0;

        const height =
            metadata.height || 0;

        console.log(
            "Image dimensions:",
            width,
            "x",
            height
        );

        // ถ้าภาพเล็กมากจริง ๆ
        if (
            width < 500 ||
            height < 500
        ) {

            return "Blur";
        }

        return "Good";

    } catch (err) {

        console.warn(
            "Image quality detection failed:",
            err
        );

        return "Normal";
    }
}

// =========================================================
// Crop Meter Display
// =========================================================
//
// รูปมิเตอร์ของเรา:
//
// ┌───────────────────────┐
// │ 0 0 0 1 | 4 0 7      │
// └───────────────────────┘
//
// ขั้นแรก Crop เฉพาะช่องตัวเลข
//
// =========================================================

async function cropMeterDisplay(imageBuffer) {

    const metadata =
        await sharp(imageBuffer)
            .metadata();

    const width =
        metadata.width || 0;

    const height =
        metadata.height || 0;

    if (!width || !height) {

        throw new Error(
            "ไม่สามารถอ่านขนาดรูปภาพได้"
        );
    }

    // =====================================================
    // ROI จากรูปมิเตอร์จริง
    // =====================================================

    const left =
        Math.round(width * 0.27);

    const top =
        Math.round(height * 0.22);

    const cropWidth =
        Math.round(width * 0.43);

    const cropHeight =
        Math.round(height * 0.20);

    console.log(
        "Original image:",
        {
            width,
            height
        }
    );

    console.log(
        "Meter display crop:",
        {
            left,
            top,
            width: cropWidth,
            height: cropHeight
        }
    );

    return sharp(imageBuffer)

        // อ่าน EXIF orientation
        .autoOrient()

        // Crop ช่องตัวเลข
        .extract({

            left,

            top,

            width:
                Math.min(
                    cropWidth,
                    width - left
                ),

            height:
                Math.min(
                    cropHeight,
                    height - top
                )
        })

        // ขยายให้ตัวเลขใหญ่ขึ้น
        .resize({

            width: 1800,

            height: 700,

            fit: "fill"
        })

        .grayscale()

        .normalize()

        .sharpen({
            sigma: 1.2
        })

        .png()

        .toBuffer();
}

// =========================================================
// Crop Black Digits
// =========================================================
//
// จากช่อง:
//
// 0001 | 407
//
// เอาเฉพาะฝั่ง:
//
// 0001
//
// ไม่เอาเลขแดง
//
// =========================================================

async function cropBlackDigits(displayBuffer) {

    const metadata =
        await sharp(displayBuffer)
            .metadata();

    const width =
        metadata.width || 0;

    const height =
        metadata.height || 0;

    /*
     * ช่องเลขดำอยู่ด้านซ้าย
     *
     * ตำแหน่งนี้ถูกกำหนดจากรูปมิเตอร์จริง
     */

    const left =
        Math.round(width * 0.12);

    const top =
        Math.round(height * 0.35);

    const cropWidth =
        Math.round(width * 0.53);

    const cropHeight =
        Math.round(height * 0.38);

    console.log(
        "Black digit crop:",
        {
            left,
            top,
            width: cropWidth,
            height: cropHeight
        }
    );

    return sharp(displayBuffer)

        .extract({

            left,

            top,

            width:
                Math.min(
                    cropWidth,
                    width - left
                ),

            height:
                Math.min(
                    cropHeight,
                    height - top
                )
        })

        // =================================================
        // แก้ความเอียงของตัวเลข
        // =================================================

        .rotate(-8, {

            background: {
                r: 255,
                g: 255,
                b: 255,
                alpha: 1
            }
        })

        // =================================================
        // ขยายอีกครั้ง
        // =================================================

        .resize({

            width: 1800,

            height: 600,

            fit: "contain",

            background: {
                r: 255,
                g: 255,
                b: 255,
                alpha: 1
            }
        })

        .grayscale()

        .normalize()

        .sharpen({
            sigma: 1
        })

        .png()

        .toBuffer();
}

// =========================================================
// Get OCR Confidence
// =========================================================

function getConfidence(result) {

    const words =
        result?.data?.words || [];

    const validWords =
        words.filter(
            (word) =>
                Number.isFinite(
                    Number(
                        word.confidence
                    )
                )
        );

    // -----------------------------------------------------
    // กรณีมี word confidence
    // -----------------------------------------------------

    if (validWords.length > 0) {

        const total =
            validWords.reduce(
                (sum, word) => {

                    return (
                        sum +
                        Number(
                            word.confidence
                        )
                    );

                },
                0
            );

        return Math.max(
            0,
            Math.min(
                100,
                total /
                    validWords.length
            )
        );
    }

    // -----------------------------------------------------
    // fallback ใช้ data.confidence
    // -----------------------------------------------------

    const dataConfidence =
        Number(
            result?.data?.confidence
        );

    if (
        Number.isFinite(
            dataConfidence
        )
    ) {

        return Math.max(
            0,
            Math.min(
                100,
                dataConfidence
            )
        );
    }

    return 0;
}

// =========================================================
// Clean OCR Text
// =========================================================

function cleanOCRText(text) {

    if (!text) {
        return "";
    }

    return text
        .replace(/\s+/g, "")
        .replace(/[^0-9]/g, "");
}

// =========================================================
// Extract Meter Reading
// =========================================================

function extractMeterReading(text) {

    const digitsOnly =
        cleanOCRText(text);

    console.log(
        "OCR text before extraction:",
        JSON.stringify(text)
    );

    console.log(
        "OCR digits:",
        digitsOnly
    );

    if (!digitsOnly) {

        return null;
    }

    // =====================================================
    // ตรวจจำนวนหลัก
    // =====================================================

    if (
        digitsOnly.length < 1 ||
        digitsOnly.length >
            OCR_MAX_DIGITS
    ) {

        return null;
    }

    const value =
        Number(
            digitsOnly
        );

    if (
        !Number.isInteger(value)
    ) {

        return null;
    }

    if (
        value < 0 ||
        value > OCR_MAX_READING
    ) {

        return null;
    }

    /*
     * ตัวอย่าง
     *
     * OCR = "0001"
     * Number("0001") = 1
     *
     * ดังนั้น CurrentReading = 1
     */

    return value;
}

// =========================================================
// Create OCR Variants
// =========================================================
//
// เราจะไม่ให้ Tesseract อ่านภาพเดียวแบบเดียว
//
// จะสร้างหลายแบบ:
//
// 1. Normal
// 2. Threshold 140
// 3. Threshold 160
// 4. Threshold 180
// 5. Threshold 200
//
// แล้วเลือกผลที่ดีที่สุด
//
// =========================================================

async function createOCRVariants(
    imageBuffer
) {

    const variants = [];

    // =====================================================
    // Variant 1: Normal
    // =====================================================

    const normal =
        await sharp(imageBuffer)

            .grayscale()

            .normalize()

            .sharpen({
                sigma: 1
            })

            .png()

            .toBuffer();

    variants.push({

        name: "normal",

        buffer: normal
    });

    // =====================================================
    // Variant 2: Threshold 140
    // =====================================================

    const threshold140 =
        await sharp(imageBuffer)

            .grayscale()

            .normalize()

            .threshold(140)

            .png()

            .toBuffer();

    variants.push({

        name: "threshold140",

        buffer: threshold140
    });

    // =====================================================
    // Variant 3: Threshold 160
    // =====================================================

    const threshold160 =
        await sharp(imageBuffer)

            .grayscale()

            .normalize()

            .threshold(160)

            .png()

            .toBuffer();

    variants.push({

        name: "threshold160",

        buffer: threshold160
    });

    // =====================================================
    // Variant 4: Threshold 180
    // =====================================================

    const threshold180 =
        await sharp(imageBuffer)

            .grayscale()

            .normalize()

            .threshold(180)

            .png()

            .toBuffer();

    variants.push({

        name: "threshold180",

        buffer: threshold180
    });

    // =====================================================
    // Variant 5: Threshold 200
    // =====================================================

    const threshold200 =
        await sharp(imageBuffer)

            .grayscale()

            .normalize()

            .threshold(200)

            .png()

            .toBuffer();

    variants.push({

        name: "threshold200",

        buffer: threshold200
    });

    return variants;
}

// =========================================================
// OCR One Variant
// =========================================================

async function runOCRVariant(
    worker,
    variant
) {

    console.log(
        "----------------------------------------"
    );

    console.log(
        `🔎 OCR Variant: ${variant.name}`
    );

    await worker.setParameters({

        tessedit_char_whitelist:
            "0123456789",

        tessedit_pageseg_mode:
            PSM.SINGLE_LINE,

        preserve_interword_spaces:
            "0",

        user_defined_dpi:
            "300"
    });

    const result =
        await worker.recognize(
            variant.buffer
        );

    const text =
        result?.data?.text || "";

    const confidence =
        getConfidence(result);

    const digits =
        cleanOCRText(text);

    console.log(
        `Variant ${variant.name}:`,
        JSON.stringify(text)
    );

    console.log(
        `Variant ${variant.name} digits:`,
        digits
    );

    console.log(
        `Variant ${variant.name} confidence:`,
        confidence
    );

    return {

        name:
            variant.name,

        text,

        digits,

        confidence
    };
}

// =========================================================
// Recognize Meter Digits
// =========================================================

async function recognizeMeterDigits(
    imageBuffer
) {

    const worker =
        await getOCRWorker();

    const variants =
        await createOCRVariants(
            imageBuffer
        );

    const results = [];

    // =====================================================
    // OCR ทุก Variant
    // =====================================================

    for (
        const variant
        of variants
    ) {

        const result =
            await runOCRVariant(
                worker,
                variant
            );

        results.push(
            result
        );

        /*
         * ถ้า confidence สูงและ
         * ได้เลขที่เป็นไปได้
         * สามารถหยุดได้เลย
         */

        if (
            result.digits.length >= 1 &&
            result.digits.length <=
                OCR_MAX_DIGITS &&
            result.confidence >=
                OCR_MIN_CONFIDENCE
        ) {

            console.log(
                "✅ High confidence OCR result found."
            );

            return {

                text:
                    result.text,

                confidence:
                    result.confidence,

                variant:
                    result.name
            };
        }
    }

    // =====================================================
    // ถ้ายังไม่มี Confidence สูง
    // เลือก Candidate ที่ดีที่สุด
    // =====================================================

    const validResults =
        results.filter(
            (result) => {

                return (
                    result.digits.length >=
                        1 &&
                    result.digits.length <=
                        OCR_MAX_DIGITS
                );
            }
        );

    if (
        validResults.length === 0
    ) {

        console.log(
            "❌ No OCR candidate found."
        );

        return {

            text: "",

            confidence: 0,

            variant: "none"
        };
    }

    // =====================================================
    // เรียงตาม Confidence
    // =====================================================

    validResults.sort(
        (a, b) =>
            b.confidence -
            a.confidence
    );

    const best =
        validResults[0];

    console.log(
        "🏆 Best OCR candidate:",
        {
            text: best.text,
            digits: best.digits,
            confidence:
                best.confidence,
            variant:
                best.name
        }
    );

    return {

        text:
            best.text,

        confidence:
            best.confidence,

        variant:
            best.name
    };
}

// =========================================================
// Main OCR Function
// =========================================================

export async function readMeterImage(
    file
) {

    // =====================================================
    // Validate File
    // =====================================================

    if (!file) {

        throw new Error(
            "ไม่พบไฟล์รูปภาพ"
        );
    }

    if (!file.buffer) {

        throw new Error(
            "ไม่พบข้อมูลรูปภาพ"
        );
    }

    // =====================================================
    // Start Log
    // =====================================================

    console.log(
        "========================================"
    );

    console.log(
        "Starting REAL Meter OCR..."
    );

    console.log(
        `File: ${
            file.originalname ||
            "unknown"
        }`
    );

    console.log(
        `Size: ${
            file.size ||
            file.buffer.length
        } bytes`
    );

    console.log(
        "========================================"
    );

    // =====================================================
    // 1. Image Quality
    // =====================================================

    const imageQuality =
        await detectImageQuality(
            file.buffer
        );

    console.log(
        "Image Quality:",
        imageQuality
    );

    // =====================================================
    // 2. Crop Meter Display
    // =====================================================

    const displayImage =
        await cropMeterDisplay(
            file.buffer
        );

    console.log(
        "Meter display crop completed."
    );

    // =====================================================
    // 3. Crop Black Digits
    // =====================================================

    const blackDigitsImage =
        await cropBlackDigits(
            displayImage
        );

    console.log(
        "Black digits crop completed."
    );

    // =====================================================
    // 4. OCR Multiple Variants
    // =====================================================

    const ocrResult =
        await recognizeMeterDigits(
            blackDigitsImage
        );

    // =====================================================
    // 5. Raw OCR Text
    // =====================================================

    const rawText =
        ocrResult.text || "";

    console.log(
        "Selected OCR Variant:",
        ocrResult.variant
    );

    console.log(
        "OCR Raw Text:",
        JSON.stringify(
            rawText
        )
    );

    // =====================================================
    // 6. Confidence
    // =====================================================

    const confidence =
        Number(
            ocrResult.confidence || 0
        );

    console.log(
        "OCR Confidence:",
        confidence
    );

    // =====================================================
    // 7. Extract Meter Reading
    // =====================================================

    const meterReading =
        extractMeterReading(
            rawText
        );

    console.log(
        "Meter Reading:",
        meterReading
    );

    // =====================================================
    // 8. Retake Decision
    // =====================================================

    const requiresRetake =
        meterReading === null ||
        confidence <
            OCR_MIN_CONFIDENCE ||
        imageQuality === "Blur";

    // =====================================================
    // 9. AI Status
    // =====================================================

    let aiStatus;

    if (
        meterReading === null
    ) {

        aiStatus =
            "Failed";

    } else if (
        requiresRetake
    ) {

        aiStatus =
            "Review";

    } else {

        aiStatus =
            "Success";
    }

    // =====================================================
    // 10. Final Result
    // =====================================================

    const finalResult = {

        // เลขมิเตอร์หลัก
        meterReading,

        // Confidence 0-1
        confidence:
            Number(
                (
                    confidence / 100
                ).toFixed(4)
            ),

        // ข้อความ OCR ดิบ
        rawText:
            rawText.trim(),

        // คุณภาพรูป
        imageQuality,

        // ต้องถ่ายใหม่หรือไม่
        requiresRetake,

        // สถานะ OCR
        aiStatus
    };

    console.log(
        "========================================"
    );

    console.log(
        "FINAL OCR RESULT:"
    );

    console.log(
        finalResult
    );

    console.log(
        "========================================"
    );

    return finalResult;
}