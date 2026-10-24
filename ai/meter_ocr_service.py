import sys

import json
import re
import time

from pathlib import Path

import cv2

import numpy as np

from paddleocr import TextRecognition

# ============================================================

# SMART VILLAGE

# METER OCR SERVICE

#

# อ่านเฉพาะเลขดำ 4 หลัก

#

# ตัวอย่าง:

#

# 0001       -> SUCCESS -> 1

# 0087       -> SUCCESS -> 87

# 1638       -> SUCCESS -> 1638

#

# ไม่สนใจเลขทศนิยม / เลขแดง

#

# ถ้า OCR อ่านไม่เป็นเลข แต่ตรงกับรูปแบบอักขระที่ระบบประเมินได้

# -> AI_ESTIMATED และต้องให้ผู้ใช้ยืนยัน

#

# ถ้าไม่สามารถประเมินได้ -> UNCERTAIN

# ============================================================

# ============================================================

# SETTINGS

# ============================================================

MODEL_NAME = "PP-OCRv6_medium_rec"

MIN_CONFIDENCE = 0.70
# Stop trying more image variants once a clean 4-digit result is very confident.
FAST_ACCEPT_CONFIDENCE = 0.90

BLACK_DIGIT_COUNT = 4

SAVE_DEBUG_IMAGES = True

DEBUG_FOLDER_NAME = "ocr_digits"

DISPLAY_CROP_NAME = "ocr_display_crop.png"

RESULT_JSON_NAME = "meter_ocr_result.json"

# ============================================================

# PARSE PADDLEOCR RESULT

# ============================================================

def parse_result(result):

    try:

        raw = result.json

        if callable(raw):

            raw = raw()

        if isinstance(raw, str):

            raw = json.loads(raw)

        if not isinstance(raw, dict):

            return None, None

        if (

            "res" in raw

            and isinstance(raw["res"], dict)

        ):

            res = raw["res"]

            return (

                res.get("rec_text"),

                res.get("rec_score")

            )

        return (

            raw.get("rec_text"),

            raw.get("rec_score")

        )

    except Exception as error:

        print(

            f"      Parse error: {error}"

        )

        return None, None

# ============================================================

# ACCEPT ONLY ONE DIGIT

# ============================================================

def extract_single_digit(text):

    if text is None:

        return None

    text = str(text).strip()

    if (

        len(text) == 1

        and text in "0123456789"

    ):

        return text

    return None

# ============================================================

# CROP INNER REGION

#

# ใช้ตัดขอบของช่องมิเตอร์ออก

# ============================================================

def crop_inner_region(

    image,

    ratio

):

    if image is None:

        return None

    h, w = image.shape[:2]

    x_margin = int(

        w * (1 - ratio) / 2

    )

    y_margin = int(

        h * (1 - ratio) / 2

    )

    x1 = x_margin

    x2 = w - x_margin

    y1 = y_margin

    y2 = h - y_margin

    if (

        x2 <= x1

        or y2 <= y1

    ):

        return image

    return image[

        y1:y2,

        x1:x2

    ]

# ============================================================

# PREPARE DIGIT CROPS

# ============================================================

def prepare_digit_crops(cell):

    if cell is None:

        return {}

    if cell.size == 0:

        return {}

    return {

        "full": cell.copy(),

        "inner90": crop_inner_region(

            cell,

            0.90

        ),

        "inner80": crop_inner_region(

            cell,

            0.80

        ),

        "inner70": crop_inner_region(

            cell,

            0.70

        )

    }

# ============================================================

# OCR IMAGE VARIANTS

# ============================================================

def make_ocr_variants(image):

    results = {}

    if image is None:

        return results

    if image.size == 0:

        return results

    # --------------------------------------------------------

    # Original

    # --------------------------------------------------------

    results["original"] = image.copy()

    # --------------------------------------------------------

    # Grayscale

    # --------------------------------------------------------

    gray = cv2.cvtColor(

        image,

        cv2.COLOR_BGR2GRAY

    )

    results["gray"] = cv2.cvtColor(

        gray,

        cv2.COLOR_GRAY2BGR

    )

    # --------------------------------------------------------

    # CLAHE

    # --------------------------------------------------------

    clahe = cv2.createCLAHE(

        clipLimit=2.0,

        tileGridSize=(8, 8)

    )

    clahe_gray = clahe.apply(

        gray

    )

    results["clahe"] = cv2.cvtColor(

        clahe_gray,

        cv2.COLOR_GRAY2BGR

    )

    # --------------------------------------------------------

    # Sharpen

    # --------------------------------------------------------

    kernel = np.array(

        [

            [0, -1, 0],

            [-1, 5, -1],

            [0, -1, 0]

        ],

        dtype=np.float32

    )

    sharpen = cv2.filter2D(

        clahe_gray,

        -1,

        kernel

    )

    results["sharpen"] = cv2.cvtColor(

        sharpen,

        cv2.COLOR_GRAY2BGR

    )

    # --------------------------------------------------------

    # OTSU

    # --------------------------------------------------------

    _, otsu = cv2.threshold(

        clahe_gray,

        0,

        255,

        cv2.THRESH_BINARY

        + cv2.THRESH_OTSU

    )

    results["otsu"] = cv2.cvtColor(

        otsu,

        cv2.COLOR_GRAY2BGR

    )

    # --------------------------------------------------------

    # OTSU INVERT

    # --------------------------------------------------------

    otsu_inv = cv2.bitwise_not(

        otsu

    )

    results["otsu_inverted"] = (

        cv2.cvtColor(

            otsu_inv,

            cv2.COLOR_GRAY2BGR

        )

    )

    # --------------------------------------------------------

    # Adaptive Threshold

    # --------------------------------------------------------

    adaptive = cv2.adaptiveThreshold(

        clahe_gray,

        255,

        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,

        cv2.THRESH_BINARY,

        31,

        7

    )

    results["adaptive"] = cv2.cvtColor(

        adaptive,

        cv2.COLOR_GRAY2BGR

    )

    # --------------------------------------------------------

    # Adaptive Inverted

    # --------------------------------------------------------

    adaptive_inv = cv2.bitwise_not(

        adaptive

    )

    results["adaptive_inverted"] = (

        cv2.cvtColor(

            adaptive_inv,

            cv2.COLOR_GRAY2BGR

        )

    )

    return results

# ============================================================

# PREPARE IMAGE FOR OCR

# ============================================================

def prepare_for_ocr(image):

    if image is None:

        return None

    if image.size == 0:

        return None

    h, w = image.shape[:2]

    # --------------------------------------------------------

    # Add white border

    # --------------------------------------------------------

    border_x = max(

        10,

        int(w * 0.18)

    )

    border_y = max(

        10,

        int(h * 0.20)

    )

    image = cv2.copyMakeBorder(

        image,

        border_y,

        border_y,

        border_x,

        border_x,

        cv2.BORDER_CONSTANT,

        value=(255, 255, 255)

    )

    # --------------------------------------------------------

    # Upscale

    # --------------------------------------------------------

    image = cv2.resize(

        image,

        None,

        fx=4,

        fy=4,

        interpolation=cv2.INTER_CUBIC

    )

    # --------------------------------------------------------

    # Prevent extremely large image

    # --------------------------------------------------------

    max_side = 1600

    h, w = image.shape[:2]

    largest = max(

        h,

        w

    )

    if largest > max_side:

        scale = (

            max_side

            / largest

        )

        image = cv2.resize(

            image,

            None,

            fx=scale,

            fy=scale,

            interpolation=cv2.INTER_AREA

        )

    return image

# ============================================================

# RUN OCR

# ============================================================

def run_ocr(

    model,

    image

):

    try:

        results = model.predict(

            input=image,

            batch_size=1

        )

        for result in results:

            text, confidence = (

                parse_result(result)

            )

            return (

                text,

                confidence

            )

    except Exception:

        return (

            None,

            None

        )

    return (

        None,

        None

    )

# ============================================================

# AI ESTIMATE DIGIT

# ============================================================

# ถ้า OCR อ่านเป็นอักขระที่ไม่ใช่ตัวเลข แต่มีรูปแบบที่พบบ่อย

# ให้ประเมินเป็นเลขที่ใกล้เคียง และติดธง AI_ESTIMATED

# การประเมินนี้จะไม่ถูกถือว่าเป็น OCR ที่ยืนยันแล้ว

# ============================================================

OCR_DIGIT_ESTIMATE_MAP = {

    "o": "0",

    "O": "0",

    "ó": "0",

    "ò": "0",

    "ô": "0",

    "ö": "0",

    "q": "9",

    "Q": "9",

    "i": "1",

    "I": "1",

    "l": "1",

    "L": "1",

    "z": "2",

    "Z": "2",

    "s": "5",

    "S": "5",

    "g": "6",

    "G": "6",

    "t": "7",

    "T": "7",

    "b": "8",

    "B": "8",

}

def estimate_digit_from_ocr_text(text):

    """

    ประเมินเลขจาก OCR raw text เมื่อ OCR ไม่คืนค่าเป็น 0-9

    คืนค่า (digit, reason) หรือ (None, None)

    """

    if text is None:

        return None, None

    raw = str(text).strip()

    if len(raw) != 1:

        return None, None

    if raw in "0123456789":

        return raw, "OCR_DIGIT"

    estimated = OCR_DIGIT_ESTIMATE_MAP.get(raw)

    if estimated is not None:

        return estimated, "OCR_TEXT_ESTIMATE"

    return None, None

# ============================================================

# RECOGNIZE ONE DIGIT

# ============================================================

def recognize_digit(model, cell, white_on_black=False):

    """OCR หนึ่งหลัก และประเมินเลขเมื่อ OCR ได้อักขระที่ไม่ใช่ 0-9."""

    if cell is None or cell.size == 0:

        return {

            "digit": None,

            "confidence": None,

            "crop": "full",

            "variant": None,

            "rawText": None,

            "reason": "OCR_INCOMPLETE",

            "source": None,

            "estimated": False,

        }

    gray = cv2.cvtColor(cell, cv2.COLOR_BGR2GRAY)

    variants = [

        ("original", gray),

        ("inverted", cv2.bitwise_not(gray)),

    ]

    best = None

    best_estimated = None

    for variant_name, variant in variants:

        prepared = prepare_for_ocr(

            cv2.cvtColor(variant, cv2.COLOR_GRAY2BGR)

        )

        if prepared is None:

            continue

        text, confidence = run_ocr(model, prepared)

        digit = extract_single_digit(text)

        try:

            confidence = (

                float(confidence)

                if confidence is not None

                else None

            )

        except Exception:

            confidence = None

        candidate = {

            "digit": digit,

            "confidence": confidence,

            "crop": "full",

            "variant": variant_name,

            "rawText": text,

            "source": "OCR",

            "estimated": False,

        }

        # เก็บผล OCR ที่ดีที่สุดไว้ก่อน

        if (

            best is None

            or (

                confidence is not None

                and (

                    best["confidence"] is None

                    or confidence > best["confidence"]

                )

            )

        ):

            best = candidate

        # ถ้า OCR ได้เลขโดยตรงและมั่นใจพอ → ใช้ทันที

        if (

            digit is not None

            and confidence is not None

            and confidence >= MIN_CONFIDENCE

        ):

            candidate["reason"] = None

            return candidate

        # ถ้า OCR ได้อักขระที่ไม่ใช่เลข → ลอง AI estimate

        estimated_digit, estimate_reason = (

            estimate_digit_from_ocr_text(text)

        )

        if estimated_digit is not None:

            estimated_candidate = {

                "digit": estimated_digit,

                "confidence": confidence,

                "crop": "full",

                "variant": variant_name,

                "rawText": text,

                "reason": "AI_ESTIMATED",

                "source": "AI_ESTIMATED",

                "estimated": True,

                "estimateReason": estimate_reason,

            }

            if (

                best_estimated is None

                or (

                    confidence is not None

                    and (

                        best_estimated["confidence"] is None

                        or confidence > best_estimated["confidence"]

                    )

                )

            ):

                best_estimated = estimated_candidate

    # ถ้ามีผล estimate ให้ใช้ estimate

    # แต่ยังติดธง AI_ESTIMATED เพื่อให้ frontend ขอการยืนยัน

    if best_estimated is not None:

        return best_estimated

    # ถ้ามี OCR digit แต่ confidence ต่ำ → ยังไม่ผ่าน

    if best is not None:

        return {

            **best,

            "digit": None,

            "reason": "LOW_CONFIDENCE",

            "source": "OCR",

            "estimated": False,

        }

    return {

        "digit": None,

        "confidence": None,

        "crop": "full",

        "variant": None,

        "rawText": None,

        "reason": "OCR_INCOMPLETE",

        "source": None,

        "estimated": False,

    }

# ============================================================

# CROP DISPLAY

# ============================================================

def crop_display(image):

    h, w = image.shape[:2]

    top = int(

        h * 0.08

    )

    bottom = int(

        h * 0.92

    )

    left = int(

        w * 0.03

    )

    right = int(

        w * 0.97

    )

    return image[

        top:bottom,

        left:right

    ]

# ============================================================

# FIND BLACK DIGIT REGION

#

# ไม่สนใจเลขแดง

# ใช้พื้นที่ฝั่งซ้ายของ display

# ============================================================

def detect_white_on_black(display):

    gray = cv2.cvtColor(display, cv2.COLOR_BGR2GRAY)

    return float(np.mean(gray)) < 125

def detect_black_region(display):

    h, w = display.shape[:2]

    # White digits on a dark display: do NOT threshold dark pixels,

    # because the black background would become the whole region.

    if detect_white_on_black(display):

        return {"x1": int(w * 0.02), "x2": int(w * 0.82)}

    gray = cv2.cvtColor(display, cv2.COLOR_BGR2GRAY)

    _, mask = cv2.threshold(gray, 145, 255, cv2.THRESH_BINARY_INV)

    ys, xs = np.where(mask > 0)

    if len(xs) == 0:

        return {"x1": int(w * 0.02), "x2": int(w * 0.82)}

    x_min, x_max = int(np.min(xs)), int(np.max(xs))

    width = x_max - x_min + 1

    max_black_width = int(w * 0.82)

    x_start = max(0, x_min - int(width * 0.05))

    x_end = min(w, x_start + max_black_width)

    if x_end - x_start < w * 0.30:

        x_start, x_end = int(w * 0.02), int(w * 0.82)

    return {"x1": x_start, "x2": x_end}

# ============================================================

# SPLIT INTO 4 DIGITS

# ============================================================

def split_four_digits(

    region

):

    if region is None:

        return []

    if region.size == 0:

        return []

    h, w = region.shape[:2]

    step = (

        w / 4

    )

    cells = []

    for index in range(4):

        x1 = int(

            round(

                index * step

            )

        )

        x2 = int(

            round(

                (index + 1) * step

            )

        )

        x1 = max(

            0,

            min(

                x1,

                w - 1

            )

        )

        x2 = max(

            x1 + 1,

            min(

                x2,

                w

            )

        )

        cells.append(

            region[

                :,

                x1:x2

            ]

        )

    return cells

# ============================================================

# SAVE DEBUG DIGIT

# ============================================================

def save_debug_digit(

    folder,

    position,

    cell

):

    filename = (

        f"digit_{position}_black.png"

    )

    path = (

        folder

        / filename

    )

    cv2.imwrite(

        str(path),

        cell

    )

    return path

# ============================================================

# UNCERTAIN RESULT

# ============================================================

def create_uncertain_result(

    image_path,

    digit_results,

    reason=None

):

    # --------------------------------------------------------

    # Determine reason automatically when not provided

    # --------------------------------------------------------

    if reason is None:

        reasons = [

            item.get("reason")

            for item in digit_results

            if item.get("reason")

        ]

        if "LOW_CONFIDENCE" in reasons:

            reason = "LOW_CONFIDENCE"

        elif "OCR_INCOMPLETE" in reasons:

            reason = "OCR_INCOMPLETE"

        else:

            reason = "OCR_INCOMPLETE"

    # --------------------------------------------------------

    # Actions that the frontend/backend can use

    # --------------------------------------------------------

    recommended_actions = [

        "RETAKE_PHOTO",

        "MANUAL_ENTRY",

        "SEND_FOR_REVIEW"

    ]

    output = {

        "model": MODEL_NAME,

        "image": str(

            image_path

        ),

        "status": "UNCERTAIN",

        "meterType": "4_DIGIT",

        "blackDigits": None,

        "meterReading": None,

        "confidence": None,

        "minimumConfidence": None,

        "uncertainReason": reason,

        "recommendedActions": recommended_actions,

        "digits": digit_results

    }

    save_result(

        image_path,

        output

    )

    print()

    print(

        "=" * 70

    )

    print(

        "FINAL RESULT : UNCERTAIN"

    )

    print(

        "=" * 70

    )

    print()

    print(

        f"Reason      : {reason}"

    )

    print(

        "Actions     :"

    )

    for action in recommended_actions:

        print(

            f"  - {action}"

        )

    print()

    print(

        json.dumps(

            output,

            ensure_ascii=True,

            indent=2

        )

    )

    return output

# ============================================================

# SAVE JSON

# ============================================================

def save_result(

    image_path,

    output

):

    output_path = (

        image_path.parent

        / RESULT_JSON_NAME

    )

    try:

        with open(

            output_path,

            "w",

            encoding="utf-8"

        ) as file:

            json.dump(

                output,

                file,

                ensure_ascii=False,

                indent=2

            )

        print(

            f"JSON saved: "

            f"{output_path}"

        )

    except Exception as error:

        print(

            f"WARNING: "

            f"Cannot save JSON: "

            f"{error}"

        )

# ============================================================

# PROCESS IMAGE

# ============================================================

def detect_display_candidates(image):
    """
    Detect likely 4-digit counter windows using rectangular contours.

    The detector rejects large outer-meter arcs and lower logo/text regions,
    then ranks plausible horizontal windows by geometry and location.
    """
    h, w = image.shape[:2]
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    gray = cv2.GaussianBlur(gray, (5, 5), 0)

    edge_sets = [
        cv2.Canny(gray, 35, 110),
        cv2.Canny(gray, 60, 170),
    ]

    candidates = []

    for edges in edge_sets:
        closed = cv2.morphologyEx(
            edges,
            cv2.MORPH_CLOSE,
            cv2.getStructuringElement(cv2.MORPH_RECT, (5, 3)),
            iterations=2,
        )
        contours, _ = cv2.findContours(
            closed, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE
        )

        for contour in contours:
            perimeter = cv2.arcLength(contour, True)
            if perimeter <= 0:
                continue

            approx = cv2.approxPolyDP(
                contour, 0.025 * perimeter, True
            )
            x, y, cw, ch = cv2.boundingRect(approx)

            if cw <= 0 or ch <= 0:
                continue

            aspect = cw / float(ch)
            area_ratio = (cw * ch) / float(w * h)
            width_ratio = cw / float(w)
            height_ratio = ch / float(h)
            center_x = (x + cw / 2.0) / w
            center_y = (y + ch / 2.0) / h

            # Plausible mechanical counter window:
            # horizontal, not tiny, not the entire meter body,
            # and above the lower logo/decimal dial region.
            if len(approx) < 4:
                continue
            if not (1.65 <= aspect <= 4.5):
                continue
            if not (0.012 <= area_ratio <= 0.12):
                continue
            if not (0.20 <= width_ratio <= 0.78):
                continue
            if not (0.035 <= height_ratio <= 0.24):
                continue
            if not (0.12 <= center_x <= 0.88):
                continue
            if not (0.18 <= center_y <= 0.76):
                continue

            # Pad enough to keep the digits, but avoid too much background.
            pad_x = max(5, int(cw * 0.045))
            pad_y = max(4, int(ch * 0.10))
            x1 = max(0, x - pad_x)
            y1 = max(0, y - pad_y)
            x2 = min(w, x + cw + pad_x)
            y2 = min(h, y + ch + pad_y)

            bw = x2 - x1
            bh = y2 - y1
            box_aspect = bw / float(max(1, bh))
            box_area_ratio = (bw * bh) / float(w * h)
            box_center_y = (y1 + y2) / (2.0 * h)

            # Favor the expected wide counter window around the middle
            # of the frame; this is ranking only, not OCR confidence.
            aspect_score = max(
                0.0, 1.0 - abs(box_aspect - 2.5) / 2.5
            )
            area_score = max(
                0.0, 1.0 - abs(box_area_ratio - 0.055) / 0.12
            )
            vertical_score = max(
                0.0, 1.0 - abs(box_center_y - 0.46) / 0.46
            )
            center_score = max(
                0.0, 1.0 - abs(center_x - 0.5) / 0.5
            )
            score = (
                0.40 * aspect_score
                + 0.25 * area_score
                + 0.25 * vertical_score
                + 0.10 * center_score
            )

            candidates.append({
                "box": (x1, y1, x2, y2),
                "score": score,
            })

    # Deduplicate overlapping detections, keeping the higher-scoring box.
    candidates.sort(key=lambda item: item["score"], reverse=True)
    unique = []

    def intersection_over_union(a, b):
        ax1, ay1, ax2, ay2 = a
        bx1, by1, bx2, by2 = b
        ix1, iy1 = max(ax1, bx1), max(ay1, by1)
        ix2, iy2 = min(ax2, bx2), min(ay2, by2)
        iw, ih = max(0, ix2 - ix1), max(0, iy2 - iy1)
        intersection = iw * ih
        area_a = max(0, ax2 - ax1) * max(0, ay2 - ay1)
        area_b = max(0, bx2 - bx1) * max(0, by2 - by1)
        union = area_a + area_b - intersection
        return intersection / union if union else 0.0

    for candidate in candidates:
        box = candidate["box"]
        if any(
            intersection_over_union(box, old["box"]) >= 0.55
            for old in unique
        ):
            continue
        unique.append(candidate)

    unique = unique[:8]

    print("Candidate boxes after geometric filtering:")
    for index, candidate in enumerate(unique, start=1):
        x1, y1, x2, y2 = candidate["box"]
        print(
            f"  {index}: box={x1},{y1},{x2},{y2} "
            f"geometry_score={candidate['score']:.3f}"
        )

    # Keep return format compatible with process_image().
    return [item["box"] for item in unique]

def process_image(image_path, model=None):

    """Auto-detect likely meter counter window, then OCR full window.

    If a model is provided by the persistent worker, reuse it instead of
    loading a new PaddleOCR model for each image.
    """

    process_started_at = time.perf_counter()

    print()

    print("=" * 70)

    print("SMART VILLAGE - AUTO ROI OCR")

    print("=" * 70)

    print(f"Image: {image_path}")

    print(f"Model: {MODEL_NAME}")

    print(f"Minimum confidence: {MIN_CONFIDENCE:.2f}")

    image = cv2.imread(str(image_path))

    if image is None:

        print("ERROR: Cannot read image.")

        return create_uncertain_result(image_path, [], "IMAGE_READ_FAILED")

    h, w = image.shape[:2]

    print(f"Original size: {w} x {h}")

    debug_dir = image_path.parent / "meter_roi_debug"

    debug_dir.mkdir(parents=True, exist_ok=True)

    cv2.imwrite(str(debug_dir / "original_with_candidates_base.jpg"), image)

    candidates = detect_display_candidates(image)

    print(f"Auto-detected ROI candidates: {len(candidates)}")

    # Save an annotated frame so we can verify what OpenCV detected.

    annotated = image.copy()

    for idx, (x1, y1, x2, y2) in enumerate(candidates, start=1):

        cv2.rectangle(annotated, (x1, y1), (x2, y2), (0, 255, 0), 2)

        cv2.putText(annotated, str(idx), (x1, max(20, y1 - 5)),

                    cv2.FONT_HERSHEY_SIMPLEX, 0.65, (0, 255, 0), 2)

    cv2.imwrite(str(debug_dir / "detected_candidates.jpg"), annotated)

    if not candidates:
        # The frontend may already send a cropped image containing only
        # the meter counter. In that case, use the whole image as an ROI
        # only when its dimensions resemble a horizontal counter crop.
        aspect_ratio = w / float(max(1, h))
        is_likely_counter_crop = (
            w >= 200
            and h >= 60
            and 1.8 <= aspect_ratio <= 4.8
        )

        if is_likely_counter_crop:
            print(
                "No rectangular ROI found; input resembles a pre-cropped "
                "counter. Using the full image as a fallback ROI."
            )
            candidates = [(0, 0, w, h)]
            cv2.imwrite(
                str(debug_dir / "fallback_full_image_roi.jpg"),
                image
            )
        else:
            print("No rectangular counter candidate detected.")
            return create_uncertain_result(
                image_path, [], "ROI_NOT_FOUND"
            )

    if model is None:
        model_load_started_at = time.perf_counter()
        print("Loading PP-OCRv6...")
        model = TextRecognition(model_name=MODEL_NAME, device="cpu")
        print(f"Model loaded in {time.perf_counter() - model_load_started_at:.2f}s.")
    else:
        print("Using already-loaded PP-OCRv6 model.")

    best = None

    tested = []

    for idx, (x1, y1, x2, y2) in enumerate(candidates, start=1):

        roi = image[y1:y2, x1:x2]

        if roi is None or roi.size == 0 or roi.shape[0] < 2 or roi.shape[1] < 2:

            continue

        roi_path = debug_dir / f"auto_roi_{idx:02d}.png"

        cv2.imwrite(str(roi_path), roi)

        gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)

        clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(gray)

        # Extra conservative variant: suppress saturated blue frame lines
        # before OCR. Keep the original gray/CLAHE variants for comparison.
        # Inpainting is limited to blue pixels so black digit strokes remain.
        hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
        blue_mask = cv2.inRange(
            hsv,
            np.array([85, 35, 35], dtype=np.uint8),
            np.array([135, 255, 255], dtype=np.uint8),
        )
        if cv2.countNonZero(blue_mask) > 0:
            blue_mask = cv2.dilate(
                blue_mask,
                cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3)),
                iterations=1,
            )
            debordered_bgr = cv2.inpaint(roi, blue_mask, 2, cv2.INPAINT_TELEA)
            debordered_gray = cv2.cvtColor(debordered_bgr, cv2.COLOR_BGR2GRAY)
            debordered_clahe = cv2.createCLAHE(
                clipLimit=2.0, tileGridSize=(8, 8)
            ).apply(debordered_gray)
            variants = [
                ("gray", gray),
                ("clahe", clahe),
                ("deborder", debordered_gray),
                ("deborder_clahe", debordered_clahe),
            ]
            cv2.imwrite(str(debug_dir / f"auto_roi_{idx:02d}_deborder.png"), debordered_gray)
        else:
            variants = [("gray", gray), ("clahe", clahe)]

        for variant_name, variant in variants:

            # Add a white border and enlarge to improve recognition.

            bordered = cv2.copyMakeBorder(

                variant, 18, 18, 24, 24,

                cv2.BORDER_CONSTANT, value=255

            )

            scale = min(4.0, 1600.0 / max(bordered.shape[:2]))

            scale = max(1.0, scale)

            resized = cv2.resize(

                bordered, None, fx=scale, fy=scale,

                interpolation=cv2.INTER_CUBIC

            )

            ocr_input = cv2.cvtColor(resized, cv2.COLOR_GRAY2BGR)

            raw_text, confidence = run_ocr(model, ocr_input)

            raw_text = str(raw_text).strip() if raw_text is not None else ""

            try:

                confidence = float(confidence) if confidence is not None else None

            except (TypeError, ValueError):

                confidence = None

            # Accept exactly four ASCII digits. PaddleOCR may insert spaces
            # between recognized digits (for example, "5 9 0 2"). Remove
            # whitespace only when the entire result consists of four digits
            # separated by whitespace; reject letters, punctuation, and any
            # extra text rather than accidentally joining unrelated numbers.
            spaced_digits_pattern = r"^[0-9](?:\s*[0-9]){3}$"
            if re.fullmatch(spaced_digits_pattern, raw_text):
                digits = re.sub(r"\s+", "", raw_text)
            else:
                digits = ""

            print(

                f"ROI {idx:02d} {variant_name:5s} box={x1},{y1},{x2},{y2} "

                f"raw={raw_text or 'NONE'} digits={digits or 'NONE'} "

                f"conf={confidence if confidence is not None else 0:.4f}"

            )

            tested.append({

                "idx": idx, "variant": variant_name,

                "box": (x1, y1, x2, y2), "raw": raw_text,

                "digits": digits, "confidence": confidence,

                "roi_path": str(roi_path),

            })

            # Do not accept partial digits or guessed characters.

            if len(digits) == BLACK_DIGIT_COUNT and confidence is not None:

                score = confidence

                if best is None or score > best["confidence"]:

                    best = {

                        "digits": digits,

                        "confidence": confidence,

                        "raw": raw_text,

                        "idx": idx,

                        "variant": variant_name,

                        "box": (x1, y1, x2, y2),

                        "roi_path": str(roi_path),

                    }

                # Fast path: a clean four-digit result with confidence >= 0.90
                # is accepted immediately; skip remaining image variants.
                # Lower-confidence results still test other variants as before.
                if confidence >= FAST_ACCEPT_CONFIDENCE:
                    print(
                        f"Fast path: accepted {digits} from {variant_name} "
                        f"at confidence {confidence:.4f}; skipping remaining variants."
                    )
                    break

    if best is None:

        print("OCR INCOMPLETE: no auto ROI returned exactly 4 digits.")

        fallback = max(

            tested,

            key=lambda item: item["confidence"] if item["confidence"] is not None else 0.0,

            default=None,

        )

        digit_result = {

            "position": 1,

            "group": "BLACK",

            "digit": fallback["digits"] if fallback and fallback["digits"] else None,

            "confidence": fallback["confidence"] if fallback else None,

            "crop": f"auto_roi_{fallback['idx']:02d}" if fallback else "auto_roi",

            "variant": fallback["variant"] if fallback else None,

            "rawText": fallback["raw"] if fallback else None,

            "reason": "OCR_INCOMPLETE",

            "source": "OCR" if fallback else None,

            "estimated": False,

            "estimateReason": None,

        }

        return create_uncertain_result(image_path, [digit_result], "OCR_INCOMPLETE")

    digits = best["digits"]

    confidence = best["confidence"]

    x1, y1, x2, y2 = best["box"]

    cv2.imwrite(str(image_path.parent / DISPLAY_CROP_NAME), image[y1:y2, x1:x2])

    digit_result = {

        "position": 1,

        "group": "BLACK",

        "digit": digits,

        "confidence": confidence,

        "crop": f"auto_roi_{best['idx']:02d}",

        "variant": best["variant"],

        "rawText": best["raw"],

        "reason": None if confidence >= MIN_CONFIDENCE else "LOW_CONFIDENCE",

        "source": "OCR",

        "estimated": False,

        "estimateReason": None,

        "image": best["roi_path"],

    }

    if confidence < MIN_CONFIDENCE:

        return create_uncertain_result(image_path, [digit_result], "LOW_CONFIDENCE")

    meter_reading = int(digits)

    output = {

        "model": MODEL_NAME,

        "image": str(image_path),

        "status": "SUCCESS",

        "meterType": "4_DIGIT",

        "blackDigits": digits,

        "meterReading": meter_reading,

        "confidence": round(confidence, 4),

        "minimumConfidence": MIN_CONFIDENCE,

        "requiresConfirmation": False,

        "selectedROI": f"auto_roi_{best['idx']:02d}",

        "digits": [digit_result],

    }

    print("=" * 70)

    print("FINAL RESULT: SUCCESS")

    print(f"OCR processing time (after model load): {time.perf_counter() - process_started_at:.2f}s")

    print(f"Digits: {digits}")

    print(f"Value: {meter_reading}")

    print(f"Confidence: {confidence:.4f}")

    print(f"Selected ROI: auto_roi_{best['idx']:02d}")

    print("=" * 70)

    save_result(image_path, output)

    print(json.dumps(output, ensure_ascii=False, indent=2))

    return output

# ============================================================

# MAIN

# ============================================================

def run_worker():
    """Persistent JSON-lines worker. Loads PaddleOCR once per process."""
    import contextlib

    print("Loading PP-OCRv6 persistent worker...", file=sys.stderr, flush=True)
    started = time.perf_counter()
    model = TextRecognition(model_name=MODEL_NAME, device="cpu")
    print(
        f"Persistent OCR model ready in {time.perf_counter() - started:.2f}s.",
        file=sys.stderr,
        flush=True,
    )

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
            image_path = Path(request.get("imagePath", ""))
            if not image_path.is_file():
                result = create_uncertain_result(str(image_path), [], "IMAGE_READ_FAILED")
            else:
                # Keep all existing OCR diagnostics off stdout; stdout is the
                # machine-readable one-line response channel for Node.js.
                with contextlib.redirect_stdout(sys.stderr):
                    result = process_image(image_path, model=model)
            print(json.dumps(result, ensure_ascii=False), flush=True)
        except Exception as error:
            print(
                json.dumps({"status": "ERROR", "error": str(error)}, ensure_ascii=False),
                flush=True,
            )


def main():
    if len(sys.argv) >= 2 and sys.argv[1] == "--worker":
        run_worker()
        return

    if len(sys.argv) < 2:
        print("Usage: python ai/meter_ocr_service.py image.png | --worker")
        sys.exit(1)

    image_path = Path(sys.argv[1])
    if not image_path.exists():
        print(f"ERROR: Image not found: {image_path}")
        sys.exit(1)

    process_image(image_path)

# ============================================================

# ENTRY POINT

# ============================================================

if __name__ == "__main__":

    main()