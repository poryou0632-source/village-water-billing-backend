
import os
import cv2
import numpy as np

from paddleocr import PaddleOCR

try:
    from .slip_preprocessing import preprocess_slip
except ImportError:
    from slip_preprocessing import preprocess_slip


# ==========================================
# Configuration
# ==========================================

SLIP_OCR_LANG = os.getenv("SLIP_OCR_LANG", "th")

MIN_CONFIDENCE = 0.70

# OCR Engine is initialized only once.
_ocr_engine = None


# ==========================================
# Load PaddleOCR
# ==========================================

def load_slip_ocr():
    """Load and reuse PaddleOCR engine."""

    global _ocr_engine

    if _ocr_engine is not None:
        return _ocr_engine

    print("[SLIP OCR] Loading PaddleOCR...")

    _ocr_engine = PaddleOCR(
        lang=SLIP_OCR_LANG,
        use_doc_orientation_classify=False,
        use_doc_unwarping=False,
        use_textline_orientation=False
    )

    print("[SLIP OCR] PaddleOCR loaded successfully.")

    return _ocr_engine


# ==========================================
# Extract OCR Result
# ==========================================

def extract_ocr_result(result):
    """
    Extract text, confidence and bounding boxes
    from PaddleOCR 3.x result.
    """

    if result is None:
        return {
            "texts": [],
            "scores": [],
            "boxes": [],
            "raw_text": "",
            "confidence": 0.0
        }

    texts = result.get("rec_texts", []) or []
    scores = result.get("rec_scores", []) or []
    boxes = result.get("rec_polys", []) or []

    clean_texts = []
    clean_scores = []
    clean_boxes = []

    for index, text in enumerate(texts):

        if not text:
            continue

        try:
            score = float(scores[index])
        except (IndexError, TypeError, ValueError):
            score = 0.0

        box = None

        if index < len(boxes):
            try:
                box = np.asarray(
                    boxes[index]
                ).astype(float).tolist()
            except (TypeError, ValueError):
                box = None

        clean_texts.append(str(text))
        clean_scores.append(score)
        clean_boxes.append(box)

    raw_text = "\n".join(clean_texts)

    confidence = (
        float(np.mean(clean_scores))
        if clean_scores
        else 0.0
    )

    return {
        "texts": clean_texts,
        "scores": clean_scores,
        "boxes": clean_boxes,
        "raw_text": raw_text,
        "confidence": round(confidence, 4)
    }


# ==========================================
# Run OCR on One Image
# ==========================================

def run_ocr_on_image(ocr_engine, image):
    """Run PaddleOCR on an OpenCV image."""

    results = ocr_engine.predict(image)

    if not results:
        return extract_ocr_result(None)

    return extract_ocr_result(results[0])


# ==========================================
# Calculate OCR Score
# ==========================================

def calculate_result_score(result):
    """
    Heuristic score for comparing OCR variants.
    Not a probability of correctness.
    """

    texts = result["texts"]
    confidence = result["confidence"]

    if not texts:
        return 0.0

    text_length = sum(len(text) for text in texts)

    length_factor = min(text_length / 80.0, 1.0)

    return confidence * (0.5 + 0.5 * length_factor)


# ==========================================
# Check Essential Fields
# ==========================================

def has_essential_fields(text):
    """
    Check whether amount, date and transaction reference
    can be extracted from OCR text.
    """

    try:
        try:
            from .slip_data_extractor import (
                extract_amount,
                extract_datetime,
                extract_transaction_ref
            )
        except ImportError:
            from slip_data_extractor import (
                extract_amount,
                extract_datetime,
                extract_transaction_ref
            )

        amount = extract_amount(text)

        transfer_date, _ = extract_datetime(text)

        transaction_ref = extract_transaction_ref(text)

        return all([
            amount is not None,
            transfer_date is not None,
            transaction_ref is not None
        ])

    except Exception as error:
        print(f"[SLIP OCR] Field check error: {error}")
        return False


# ==========================================
# Prepare Candidate
# ==========================================

def create_candidate(variant_name, result):
    """Create a standardized OCR candidate."""

    return {
        "variant": variant_name,
        "texts": result["texts"],
        "scores": result["scores"],
        "boxes": result["boxes"],
        "raw_text": result["raw_text"],
        "confidence": result["confidence"],
        "selection_score": calculate_result_score(result)
    }


# ==========================================
# Process Payment Slip
# ==========================================

def process_slip(image):
    """
    Fast First OCR.

    1. Read original image first.
    2. If essential data is missing or confidence is low,
       retry enhanced and sharpened images.
    3. Keep text, confidence and bounding boxes.
    """

    try:

        if image is None:
            raise ValueError("Slip image is required.")

        if not isinstance(image, np.ndarray):
            raise TypeError(
                "Image must be a numpy.ndarray."
            )

        if image.size == 0:
            raise ValueError("Slip image is empty.")

        # Load OCR engine once.
        ocr_engine = load_slip_ocr()

        candidate_results = []

        # ----------------------------------
        # First pass: Original image
        # ----------------------------------

        original_result = run_ocr_on_image(
            ocr_engine,
            image
        )

        original_candidate = create_candidate(
            "original",
            original_result
        )

        candidate_results.append(original_candidate)

        original_is_good = (
            bool(original_result["texts"])
            and original_result["confidence"] >= MIN_CONFIDENCE
            and has_essential_fields(original_result["raw_text"])
        )

        # ----------------------------------
        # Retry only when necessary
        # ----------------------------------

        if original_is_good:

            best_result = original_candidate

        else:

            print("[SLIP OCR] Original result incomplete. Retrying...")

            image_variants = preprocess_slip(image)

            for variant_name, processed_image in image_variants.items():

                if variant_name == "original":
                    continue

                result = run_ocr_on_image(
                    ocr_engine,
                    processed_image
                )

                candidate = create_candidate(
                    variant_name,
                    result
                )

                candidate_results.append(candidate)

            best_result = max(
                candidate_results,
                key=lambda item: item["selection_score"],
                default=None
            )

        # ----------------------------------
        # Validate result
        # ----------------------------------

        if not best_result or not best_result["texts"]:

            return {
                "success": False,
                "message": "ไม่สามารถอ่านข้อความจากสลิปได้",
                "raw_text": "",
                "lines": [],
                "confidence": 0.0,
                "status": "Failed",
                "selected_variant": None,
                "candidates": candidate_results
            }

        confidence = best_result["confidence"]

        essential_data_found = has_essential_fields(
            best_result["raw_text"]
        )

        status = (
            "Success"
            if confidence >= MIN_CONFIDENCE and essential_data_found
            else "ReviewRequired"
        )

        # ----------------------------------
        # Build structured OCR lines
        # ----------------------------------

        lines = []

        for index, text in enumerate(best_result["texts"]):

            score = (
                best_result["scores"][index]
                if index < len(best_result["scores"])
                else 0.0
            )

            box = (
                best_result["boxes"][index]
                if index < len(best_result["boxes"])
                else None
            )

            lines.append({
                "text": text,
                "confidence": score,
                "box": box
            })

        return {
            "success": True,
            "message": "Slip OCR completed.",
            "raw_text": best_result["raw_text"],
            "lines": lines,
            "confidence": confidence,
            "selected_variant": best_result["variant"],
            "status": status,
            "candidates": candidate_results
        }

    except Exception as error:

        print(f"[SLIP OCR ERROR] {error}")

        return {
            "success": False,
            "message": str(error),
            "raw_text": "",
            "lines": [],
            "confidence": 0.0,
            "status": "Failed",
            "selected_variant": None,
            "candidates": []
        }


# ==========================================
# Crop Text Region
# ==========================================

def crop_text_region(
    image,
    box,
    padding=15,
    scale=2
):
    """
    Crop a text region using PaddleOCR bounding box.

    Box coordinates are expected to be relative
    to the original image passed to PaddleOCR.
    """

    if image is None or box is None:
        return None

    try:

        points = np.asarray(
            box,
            dtype=np.float32
        )

        if points.ndim != 2 or points.shape[0] < 4:
            return None

        height, width = image.shape[:2]

        x_min = max(
            0,
            int(np.floor(points[:, 0].min())) - padding
        )

        y_min = max(
            0,
            int(np.floor(points[:, 1].min())) - padding
        )

        x_max = min(
            width,
            int(np.ceil(points[:, 0].max())) + padding
        )

        y_max = min(
            height,
            int(np.ceil(points[:, 1].max())) + padding
        )

        if x_max <= x_min or y_max <= y_min:
            return None

        cropped = image[
            y_min:y_max,
            x_min:x_max
        ].copy()

        if cropped.size == 0:
            return None

        if scale > 1:
            cropped = cv2.resize(
                cropped,
                None,
                fx=scale,
                fy=scale,
                interpolation=cv2.INTER_CUBIC
            )

        return cropped

    except Exception as error:

        print(f"[SLIP OCR] Crop error: {error}")

        return None


# ==========================================
# Re-read One Text Region
# ==========================================

def reread_text_region(image, box, padding=15, scale=2):
    """
    Re-run OCR on a cropped text region.

    This function does not automatically replace
    the original recognized text.
    """

    cropped = crop_text_region(
        image,
        box,
        padding=padding,
        scale=scale
    )

    if cropped is None:
        return {
            "success": False,
            "raw_text": "",
            "lines": [],
            "confidence": 0.0
        }

    try:

        ocr_engine = load_slip_ocr()

        result = run_ocr_on_image(
            ocr_engine,
            cropped
        )

        return {
            "success": bool(result["texts"]),
            "raw_text": result["raw_text"],
            "lines": [
                {
                    "text": text,
                    "confidence": score,
                    "box": box
                }
                for text, score, box in zip(
                    result["texts"],
                    result["scores"],
                    result["boxes"]
                )
            ],
            "confidence": result["confidence"]
        }

    except Exception as error:

        print(f"[SLIP OCR] Region OCR error: {error}")

        return {
            "success": False,
            "raw_text": "",
            "lines": [],
            "confidence": 0.0
        }


# ==========================================
# Process Slip from File Path
# ==========================================

def process_slip_file(image_path):
    """
    Read a local temporary image and process it.
    """

    if not os.path.isfile(image_path):

        return {
            "success": False,
            "message": "ไม่พบไฟล์ภาพสลิป",
            "raw_text": "",
            "lines": [],
            "confidence": 0.0,
            "status": "Failed",
            "candidates": []
        }

    image = cv2.imread(image_path)

    if image is None:

        return {
            "success": False,
            "message": "ไม่สามารถเปิดไฟล์ภาพได้",
            "raw_text": "",
            "lines": [],
            "confidence": 0.0,
            "status": "Failed",
            "candidates": []
        }

    return process_slip(image)
