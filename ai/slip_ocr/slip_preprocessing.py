
import cv2
import numpy as np


def validate_image(image):
    """ตรวจสอบภาพสลิป"""
    if image is None:
        raise ValueError("ไม่พบภาพสลิป")

    if not isinstance(image, np.ndarray):
        raise TypeError("Image must be a numpy array")

    if image.size == 0:
        raise ValueError("ภาพสลิปว่างเปล่า")

    return True


def resize_slip(image, max_width=2000):
    """ปรับขนาดภาพโดยรักษาสัดส่วนเดิม"""
    height, width = image.shape[:2]

    if width <= max_width:
        return image.copy()

    scale = max_width / width

    new_width = int(width * scale)
    new_height = int(height * scale)

    return cv2.resize(
        image,
        (new_width, new_height),
        interpolation=cv2.INTER_AREA
    )


def enhance_slip(image):
    """ปรับ Contrast และความคมชัด"""
    lab = cv2.cvtColor(image, cv2.COLOR_BGR2LAB)

    l_channel, a_channel, b_channel = cv2.split(lab)

    clahe = cv2.createCLAHE(
        clipLimit=2.0,
        tileGridSize=(8, 8)
    )

    enhanced_l = clahe.apply(l_channel)

    enhanced_lab = cv2.merge(
        (enhanced_l, a_channel, b_channel)
    )

    enhanced = cv2.cvtColor(
        enhanced_lab,
        cv2.COLOR_LAB2BGR
    )

    return enhanced


def sharpen_slip(image):
    """เพิ่มความคมชัดของตัวอักษร"""
    blurred = cv2.GaussianBlur(
        image,
        (0, 0),
        sigmaX=1.0
    )

    sharpened = cv2.addWeighted(
        image,
        1.5,
        blurred,
        -0.5,
        0
    )

    return sharpened


def preprocess_slip(image):
    """
    เตรียมภาพสลิปสำหรับ PaddleOCR

    Returns:
        dict:
            original: ภาพต้นฉบับ
            enhanced: ภาพปรับ Contrast
            sharpened: ภาพเพิ่มความคมชัด
    """

    validate_image(image)

    image = resize_slip(image)

    enhanced = enhance_slip(image)

    sharpened = sharpen_slip(enhanced)

    return {
        "original": image,
        "enhanced": enhanced,
        "sharpened": sharpened
    }
