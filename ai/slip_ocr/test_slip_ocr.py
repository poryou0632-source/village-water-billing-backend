
import json
import os

from slip_ocr_service import process_slip_file


def main():

    image_path = "sample_slip.jpg"

    if not os.path.exists(image_path):
        print("ไม่พบภาพ sample_slip.png")
        return

    print("Starting Slip OCR...")
    print("Processing image:", image_path)

    result = process_slip_file(image_path)

    print("\n========== OCR RESULT ==========")

    print(json.dumps(
        result,
        ensure_ascii=False,
        indent=4
    ))

    print("\n========== SUMMARY ==========")

    print("Success:", result.get("success"))
    print("Status:", result.get("status"))
    print("Confidence:", result.get("confidence"))
    print("Selected Variant:", result.get("selected_variant"))

    print("\n========== RECOGNIZED TEXT ==========")

    print(result.get("raw_text", ""))


if __name__ == "__main__":
    main()
