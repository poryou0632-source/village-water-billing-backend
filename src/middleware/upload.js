
import multer from "multer";

const storage = multer.memoryStorage();

const ALLOWED_IMAGE_TYPES = [
    "image/jpeg",
    "image/png",
    "image/webp"
];

export const upload = multer({
    storage,

    limits: {
        fileSize: 5 * 1024 * 1024,
        files: 1
    },

    fileFilter: (req, file, cb) => {
        if (!ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
            return cb(
                new Error("รองรับเฉพาะไฟล์ JPG, PNG และ WebP")
            );
        }

        cb(null, true);
    }
});
