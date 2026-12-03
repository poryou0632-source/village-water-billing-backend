
from slip_ocr_service import process_slip_file
from slip_data_extractor import extract_slip_data
import json
import os
import time

# รายชื่อภาพสลิปทั้งหมดที่ใช้ทดสอบ
sample_files = [
    "sample_slip.jpg",
    "sample_slip_2.jpg",
    "ttb.jpg",
    "กรุงเทพ.jpg",
    "ทรูมันนี่.jpg",
    "Kbank.jpg"
]

total_start = time.perf_counter()

for image_path in sample_files:

    print("\n" + "=" * 60)
    print("TEST:", image_path)
    print("=" * 60)

    if not os.path.exists(image_path):
        print("ERROR: Image file not found:", image_path)
        continue

    try:
        # Measure OCR processing time
        ocr_start = time.perf_counter()

        ocr_result = process_slip_file(image_path)

        ocr_time = time.perf_counter() - ocr_start

        print(f"\nOCR Processing Time: {ocr_time:.2f} seconds")

        print("\n========== RAW OCR RESULT ==========")
        print(json.dumps(
            ocr_result,
            ensure_ascii=False,
            indent=4,
            default=str
        ))

        if not ocr_result or not ocr_result.get("success"):
            print("\nOCR FAILED - Skip extraction")
            continue

        # Measure extraction time
        extract_start = time.perf_counter()

        structured_data = extract_slip_data(ocr_result)

        extract_time = time.perf_counter() - extract_start

        print(f"\nExtraction Time: {extract_time:.4f} seconds")

        print("\n========== STRUCTURED DATA ==========")
        print(json.dumps(
            structured_data,
            ensure_ascii=False,
            indent=4,
            default=str
        ))

    except Exception as error:
        print("\nERROR:", str(error))

total_time = time.perf_counter() - total_start

print("\n" + "=" * 60)
print(f"TOTAL TEST TIME: {total_time:.2f} seconds")
print("=" * 60)
