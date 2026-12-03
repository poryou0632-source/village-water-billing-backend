
import json

from slip_ocr_service import process_slip_file
from slip_data_extractor import extract_slip_data


result = process_slip_file("sample_slip.jpg")

if result.get("success"):

    structured_data = extract_slip_data(result)

    print("\n========== STRUCTURED SLIP DATA ==========")

    print(json.dumps(
        structured_data,
        ensure_ascii=False,
        indent=4
    ))

else:
    print("OCR Failed:", result.get("message"))
