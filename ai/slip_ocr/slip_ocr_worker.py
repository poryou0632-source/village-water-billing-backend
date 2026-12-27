
import sys
import json
import os
import traceback
from pathlib import Path
import contextlib
# ============================================================
# PATH CONFIGURATION
# ============================================================

BASE_DIR = Path(__file__).resolve().parent
SLIP_OCR_DIR = BASE_DIR / "slip_ocr"

sys.path.insert(0, str(SLIP_OCR_DIR))

from slip_ocr_service import process_slip_file
from slip_data_extractor import extract_slip_data


# ============================================================
# PROCESS ONE REQUEST
# ============================================================

def process_request(request):
    image_path = request.get("imagePath")

    if not image_path:
        raise ValueError("ไม่พบ imagePath")

    image_path = Path(image_path).resolve()

    if not image_path.is_file():
        raise FileNotFoundError("ไม่พบไฟล์ภาพสลิป")

    # Run PaddleOCR
    ocr_result = process_slip_file(str(image_path))

    if not isinstance(ocr_result, dict):
        raise ValueError("OCR returned invalid result")

    # OCR failed
    if not ocr_result.get("success"):
        return {
            "success": False,
            "status": "Failed",
            "message": ocr_result.get(
                "message",
                "ไม่สามารถอ่านข้อความจากสลิปได้"
            ),
            "ocr": ocr_result
        }

    # Extract structured fields
    extracted = extract_slip_data(ocr_result)

    return {
        "success": True,
        "status": extracted.get("ocrStatus", "ReviewRequired"),
        "message": "Slip OCR completed",
        "data": extracted,
        "ocr": {
            "confidence": ocr_result.get("confidence", 0),
            "selectedVariant": ocr_result.get(
                "selected_variant"
            ),
            "rawText": ocr_result.get("raw_text", "")
        }
    }


# ============================================================
# PERSISTENT WORKER
# ============================================================

def main():

    print(
        "[SLIP OCR WORKER] Ready",
        file=sys.stderr,
        flush=True
    )

    for line in sys.stdin:

        line = line.strip()

        if not line:
            continue

        try:
            request = json.loads(line)

            # Redirect all third-party stdout logs to stderr.
            # Keep stdout reserved for JSON responses only.
            with contextlib.redirect_stdout(sys.stderr):
                result = process_request(request)

        except Exception as error:

            print(
                "[SLIP OCR WORKER ERROR] " + str(error),
                file=sys.stderr,
                flush=True
            )

            traceback.print_exc(file=sys.stderr)

            result = {
                "success": False,
                "status": "Failed",
                "message": str(error),
                "data": None
            }

        # stdout must contain JSON only
        print(
            json.dumps(
                result,
                ensure_ascii=False,
                allow_nan=False
            ),
            flush=True
        )


if __name__ == "__main__":
    main()
