
import re
from datetime import datetime
from typing import Optional, Tuple


# =========================================================
# CONSTANTS
# =========================================================

THAI_MONTHS = {
    "ม.ค.": 1, "ม.ค": 1, "มกราคม": 1,
    "ก.พ.": 2, "ก.พ": 2, "กุมภาพันธ์": 2,
    "มี.ค.": 3, "มี.ค": 3, "มีนาคม": 3,
    "เม.ย.": 4, "เม.ย": 4, "เมษายน": 4,
    "พ.ค.": 5, "พ.ค": 5, "พฤษภาคม": 5,
    "มิ.ย.": 6, "มิ.ย": 6, "มิถุนายน": 6,
    "ก.ค.": 7, "ก.ค": 7, "กรกฎาคม": 7,
    "ส.ค.": 8, "ส.ค": 8, "สิงหาคม": 8,
    "ก.ย.": 9, "ก.ย": 9, "กันยายน": 9,
    "ต.ค.": 10, "ต.ค": 10, "ตุลาคม": 10,
    "พ.ย.": 11, "พ.ย": 11, "พฤศจิกายน": 11,
    "ธ.ค.": 12, "ธ.ค": 12, "ธันวาคม": 12
}

# เรียงชื่อเดือนยาวก่อน เพื่อไม่ให้จับชื่อย่อผิด
THAI_MONTH_PATTERN = (
    r"มกราคม|กุมภาพันธ์|มีนาคม|เมษายน|พฤษภาคม|มิถุนายน|"
    r"กรกฎาคม|สิงหาคม|กันยายน|ตุลาคม|พฤศจิกายน|ธันวาคม|"
    r"ม\.?\s*ค\.?|ก\.?\s*พ\.?|มี\.?\s*ค\.?|"
    r"เม\.?\s*ย\.?|พ\.?\s*ค\.?|มิ\.?\s*ย\.?|"
    r"ก\.?\s*ค\.?|ส\.?\s*ค\.?|ก\.?\s*ย\.?|"
    r"ต\.?\s*ค\.?|พ\.?\s*ย\.?|ธ\.?\s*ค\.?"
)

BANK_NAMES = {
    "กสิกรไทย": ["กสิกรไทย", "KBank", "Kasikorn"],
    "กรุงไทย": ["กรุงไทย", "Krungthai", "KTB"],
    "ไทยพาณิชย์": ["ไทยพาณิชย์", "SCB", "Siam Commercial"],
    "กรุงเทพ": ["ธนาคารกรุงเทพ", "Bangkok Bank", "BBL"],
    "กรุงศรี": ["กรุงศรี", "Krungsri", "BAY"],
    "ทีเอ็มบีธนชาต": [
        "ทีทีบี", "ttb", "TMBThanachart", "ทีเอ็มบีธนชาต"
    ],
    "ออมสิน": ["ออมสิน", "GSB"],
    "ธ.ก.ส.": ["ธ.ก.ส.", "BAAC"],
    "ธอส.": ["ธอส.", "GHB"],
    "TrueMoney": ["truemoney", "ทรูมันนี่", "True Money"]
}

SENDER_LABELS = ["ผู้โอน", "จาก", "ต้นทาง"]
RECEIVER_LABELS = ["ผู้รับ", "ถึง", "ไปยัง", "ไปที่", "ปลายทาง"]

AMOUNT_LABELS = [
    "จำนวนเงิน", "จำนวน", "ยอดเงิน", "amount", "total"
]

FEE_LABELS = ["ค่าธรรมเนียม", "ค่าบริการ", "fee"]

REFERENCE_LABELS = [
    "เลขที่รายการ",
    "เลขที่อ้างอิง",
    "รหัสอ้างอิง",
    "หมายเลขการทำรายการ",
    "หมายเลขรายการ",
    "reference",
    "transaction id",
    "transaction no"
]


# =========================================================
# TEXT NORMALIZATION
# =========================================================

def normalize_text(text: str) -> str:
    if not text:
        return ""

    text = str(text)
    text = text.replace("\r", "\n")
    text = text.replace("\u200b", "")
    text = text.replace("\ufeff", "")
    text = text.replace("\xa0", " ")

    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n+", "\n", text)

    return text.strip()


def normalize_digits(text: str) -> str:
    thai_digits = "๐๑๒๓๔๕๖๗๘๙"
    arabic_digits = "0123456789"

    return str(text).translate(
        str.maketrans(thai_digits, arabic_digits)
    )


def compact_text(text: str) -> str:
    return re.sub(
        r"\s+",
        " ",
        normalize_digits(normalize_text(text))
    ).strip()


# =========================================================
# BANK DETECTION
# =========================================================
def extract_bank_name(text: str) -> Optional[str]:
    normalized_text = normalize_text(text)
    text_lower = normalized_text.lower()

    # GSB: ตรวจสอบธนาคารต้นทางก่อน
    # เพราะชื่อธนาคารปลายทางอาจปรากฏก่อนคำว่า by GSB
    if re.search(r"\bby\s*gsb\b", text_lower):
        return "ออมสิน"

    # ตรวจสอบชื่อธนาคารต้นทางในข้อความหลังคำว่า "จาก"
    sender_match = re.search(
        r"จาก\s*\n(.+?)(?=\n(?:ถึง|ไปยัง|ไปที่|ผู้รับ)\b)",
        normalized_text,
        re.DOTALL
    )

    if sender_match:
        sender_section = sender_match.group(1)

        if "ออมสิน" in sender_section or "gsb" in sender_section.lower():
            return "ออมสิน"

    # Fallback ใช้กฎตรวจธนาคารเดิม
    for bank_name, keywords in BANK_NAMES.items():
        for keyword in keywords:
            if keyword.lower() in text_lower:
                return bank_name

    return None

# =========================================================
# DATE AND TIME
# =========================================================

def convert_year(year: int) -> Tuple[int, Optional[int]]:
    """
    Returns:
        gregorian_year, buddhist_year

    69   -> 2026, 2569
    2569 -> 2026, 2569
    2026 -> 2026, None
    """

    if year < 100:
        buddhist_year = 2500 + year
        return buddhist_year - 543, buddhist_year

    if year >= 2400:
        return year - 543, year

    return year, None


def normalize_month(month_text: str) -> Optional[int]:
    month_text = re.sub(r"\s+", "", month_text).strip()
    month_text = month_text.rstrip(".")

    for key, value in THAI_MONTHS.items():
        if key.rstrip(".") == month_text:
            return value

    return None


def extract_datetime_details(text: str) -> dict:
    """
    Extract date and time from OCR text.

    rawDateText:
        Preserve the original date text detected by OCR.
    transferDate:
        Normalize to Gregorian YYYY-MM-DD.
    """

    text = normalize_digits(normalize_text(text))

    result = {
        "rawDateText": None,
        "calendarType": None,
        "buddhistYear": None,
        "gregorianYear": None,
        "transferDate": None,
        "transferTime": None
    }

    # -------------------------------------
    # Thai date
    # รองรับ:
    # 30 ธ.ค. 2569
    # 30 ธ.ค.2569
    # 30 ธค2569
    # 28 พ.ย. 69
    # -------------------------------------

    thai_date_pattern = re.compile(
        rf"(?<!\d)"
        rf"(\d{{1,2}})\s*"
        rf"({THAI_MONTH_PATTERN})"
        rf"\.?\s*"
        rf"(\d{{2,4}})"
        rf"(?!\d)",
        re.IGNORECASE
    )

    match = thai_date_pattern.search(text)

    if match:
        day = int(match.group(1))
        month = normalize_month(match.group(2))
        year_raw = int(match.group(3))

        if month:
            gregorian_year, buddhist_year = convert_year(year_raw)

            calendar_type = (
                "BE"
                if year_raw < 100 or year_raw >= 2400
                else "CE"
            )

            try:
                date_obj = datetime(
                    gregorian_year,
                    month,
                    day
                )

                result.update({
                    # เก็บข้อความวันที่ตาม OCR
                    "rawDateText": match.group(0).strip(),

                    "calendarType": calendar_type,
                    "buddhistYear": buddhist_year,
                    "gregorianYear": gregorian_year,
                    "transferDate": date_obj.strftime("%Y-%m-%d")
                })

            except ValueError:
                pass

    # -------------------------------------
    # Numeric date DD/MM/YYYY or DD-MM-YYYY
    # -------------------------------------

    if result["transferDate"] is None:

        numeric_match = re.search(
            r"(?<!\d)"
            r"(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})"
            r"(?!\d)",
            text
        )

        if numeric_match:
            day = int(numeric_match.group(1))
            month = int(numeric_match.group(2))
            year_raw = int(numeric_match.group(3))

            gregorian_year, buddhist_year = convert_year(year_raw)

            calendar_type = (
                "BE"
                if year_raw < 100 or year_raw >= 2400
                else "CE"
            )

            try:
                date_obj = datetime(
                    gregorian_year,
                    month,
                    day
                )

                result.update({
                    "rawDateText": numeric_match.group(0),
                    "calendarType": calendar_type,
                    "buddhistYear": buddhist_year,
                    "gregorianYear": gregorian_year,
                    "transferDate": date_obj.strftime("%Y-%m-%d")
                })

            except ValueError:
                pass

    # -------------------------------------
    # Time HH:MM or HH:MM:SS
    # -------------------------------------

    time_match = re.search(
        r"(?<!\d)"
        r"([01]?\d|2[0-3]):([0-5]\d)"
        r"(?::[0-5]\d)?",
        text
    )

    if time_match:
        result["transferTime"] = (
            f"{int(time_match.group(1)):02d}:"
            f"{time_match.group(2)}"
        )

    return result

def extract_datetime(
    text: str
) -> Tuple[Optional[str], Optional[str]]:
    """
    คงฟังก์ชันเดิมไว้เพื่อรองรับโค้ดที่เรียกใช้งานเดิม
    """

    result = extract_datetime_details(text)

    return (
        result["transferDate"],
        result["transferTime"]
    )


# =========================================================
# AMOUNT EXTRACTION
# =========================================================

def parse_amount_value(value: str) -> Optional[float]:
    if not value:
        return None

    value = value.replace(",", "").strip()

    try:
        amount = float(value)

        if amount > 0:
            return round(amount, 2)

    except (ValueError, TypeError):
        pass

    return None


def extract_amount(text: str) -> Optional[float]:
    lines = [
        compact_text(line)
        for line in normalize_text(text).splitlines()
        if line.strip()
    ]

    number_pattern = re.compile(
        r"(?<![\d])"
        r"(?:[$฿]\s*)?"
        r"(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?"
        r"|\d+(?:\.\d{1,2})?)"
        r"(?![\d])",
        re.IGNORECASE
    )

    candidates = []

    def add_candidate(value, score):
        amount = parse_amount_value(value)

        if amount is not None:
            candidates.append({
                "amount": amount,
                "score": score
            })

    # 1. Currency symbol เช่น $15.00
    for line in lines:
        if any(label in line.lower() for label in FEE_LABELS):
            continue

        for match in re.finditer(
            r"[$฿]\s*(\d[\d,]*(?:\.\d{1,2})?)",
            line
        ):
            add_candidate(match.group(1), 120)

    # 2. ตัวเลขที่อยู่หลังป้ายจำนวนเงิน
    for index, line in enumerate(lines):
        lower_line = line.lower()

        if any(label in lower_line for label in FEE_LABELS):
            continue

        if any(label in lower_line for label in AMOUNT_LABELS):

            for offset in range(0, 4):
                target_index = index + offset

                if target_index >= len(lines):
                    break

                target = lines[target_index]

                if any(
                    label in target.lower()
                    for label in FEE_LABELS
                ):
                    break

                matches = list(number_pattern.finditer(target))

                for match in matches:
                    value = match.group(1)

                    # ข้ามเลขสั้นที่แยกบรรทัด เช่น "5"
                    # เมื่อมีตัวเลขจำนวนเงินที่ชัดเจนอยู่บรรทัดถัดไป
                    if (
                        offset > 0
                        and len(matches) == 1
                        and "." not in value
                        and "," not in value
                        and len(value) <= 2
                    ):
                        continue

                    score = 100 - offset * 5

                    if "." in value or "," in value:
                        score += 10

                    if "บาท" in target or "thb" in target.lower():
                        score += 15

                    add_candidate(value, score)

    # 3. ตัวเลขที่ตามด้วย บาท หรือ THB
    for line in lines:
        if any(label in line.lower() for label in FEE_LABELS):
            continue

        if "บาท" in line or "thb" in line.lower():
            for match in number_pattern.finditer(line):
                add_candidate(match.group(1), 80)

    # 4. Fallback: ยอดเงินเป็นตัวเลขทศนิยมเดี่ยว
    # เช่น 800.00 ที่อยู่คนละบรรทัดกับคำว่า จำนวนเงิน
    if not candidates:
        for line in lines:
            lower_line = line.lower()

            # ไม่อ่านค่าธรรมเนียม
            if any(label in lower_line for label in FEE_LABELS):
                continue

            # ไม่อ่านวันที่ เวลา หรือเลขอ้างอิง
            if any(label.lower() in lower_line for label in REFERENCE_LABELS):
                continue

            # รับเฉพาะบรรทัดที่มีตัวเลขทศนิยม 2 ตำแหน่ง
            match = re.fullmatch(
                r"\s*(\d{1,3}(?:,\d{3})*|\d+)\.(\d{2})\s*",
                line
            )

            if match:
                value = match.group(0).strip()
                add_candidate(value, 60)

    if not candidates:
        return None

    candidates.sort(
        key=lambda item: item["score"],
        reverse=True
    )

    return candidates[0]["amount"]



# =========================================================
# NAME EXTRACTION
# =========================================================

def is_bank_or_noise(line: str) -> bool:
    lower_line = compact_text(line).lower()

    noise_keywords = [
        # Bank names
        "kbank", "kasikorn", "กสิกรไทย",
        "กรุงไทย", "krungthai",
        "scb", "ไทยพาณิชย์",
        "bangkok bank", "ธนาคารกรุงเทพ",
        "กรุงเทพ", "กรุงศรี", "krungsri",
        "ttb", "tmbthanachart",
        "truemoney", "ทรูมันนี่",

        # Payment services
        "prompt pay", "promptpay",
        "wallet", "วอลเล็ท",
        "พร้อมเพย์", "ธนาคาร", "บัญชี",

        # Transaction information
        "จำนวนเงิน", "จำนวน", "ค่าธรรมเนียม",
        "เลขที่รายการ", "เลขที่อ้างอิง",
        "รหัสอ้างอิง", "หมายเลข",
        "reference", "transaction",
        "วันที่", "วันที", "วันเวลา",
        "เวลาทำรายการ", "ยอดเงิน", "บาท",

        # OCR noise and instructions
        "สแกน", "ตรวจสอบ", "สลิป",
        "รายละเอียด", "สำเร็จ", "โอนเงิน",
        "รายการ", "qr code",
        "สถานที่ทำรายการ", "สถานทีทำรายการ",
        "เพื่อตรวจสอบ",

        # App names and interface text
        "make", "prompt", "pay"
    ]

    if any(keyword in lower_line for keyword in noise_keywords):
        return True

    # ชื่อบัญชีไม่ควรมีตัวเลข
    if re.search(r"\d", line):
        return True

    # ปฏิเสธบรรทัดที่มีแต่สัญลักษณ์
    if re.fullmatch(r"[\W_]+", line, flags=re.UNICODE):
        return True

    return False


def clean_name_candidate(line: str) -> Optional[str]:
    if not line:
        return None

    line = compact_text(line)

    line = re.sub(
        r"^(ผู้โอน|ผู้รับ|จาก|ถึง|ไปยัง|ไปที่|ต้นทาง|ปลายทาง)"
        r"\s*[:：]?\s*",
        "",
        line
    ).strip(" :-：")

    if not line or is_bank_or_noise(line):
        return None

    if re.search(r"\d", line):
        return None

    if not re.search(r"[ก-๙A-Za-z]", line):
        return None

    if len(line) < 3:
        return None

    return line


def line_has_label(line: str, labels: list) -> bool:
    normalized = compact_text(line).lower()

    for label in labels:
        # ต้องเป็นคำกำกับจริง ไม่ใช่ส่วนหนึ่งของคำอื่น
        pattern = (
            r"(?<![ก-๙A-Za-z])"
            + re.escape(label.lower())
            + r"(?![ก-๙A-Za-z])"
        )

        if re.search(pattern, normalized):
            return True

    return False


def extract_name_after_label(
    lines: list,
    labels: list,
    start_index: int
) -> Optional[str]:

    current = lines[start_index]

    for label in labels:
        pattern = (
            r"(?<![ก-๙A-Za-z])"
            + re.escape(label)
            + r"(?![ก-๙A-Za-z])"
        )

        match = re.search(pattern, current, re.IGNORECASE)

        if match:
            remainder = current[match.end():].strip(" :：-")
            candidate = clean_name_candidate(remainder)

            if candidate:
                return candidate

    for next_index in range(
        start_index + 1,
        min(start_index + 6, len(lines))
    ):
        candidate_line = lines[next_index]

        if (
            line_has_label(candidate_line, SENDER_LABELS)
            or line_has_label(candidate_line, RECEIVER_LABELS)
            or line_has_label(candidate_line, AMOUNT_LABELS)
            or line_has_label(candidate_line, REFERENCE_LABELS)
        ):
            break

        candidate = clean_name_candidate(candidate_line)

        if candidate:
            return candidate

    return None


def extract_names(
    text: str
) -> Tuple[Optional[str], Optional[str]]:

    lines = [
        compact_text(line)
        for line in normalize_text(text).splitlines()
        if line.strip()
    ]

    # -------------------------------------------------
    # Extract names in original OCR order
    # First name  = Sender
    # Second name = Receiver
    # -------------------------------------------------

    name_candidates = []

    for line in lines:

        candidate = clean_name_candidate(line)

        if candidate:
            name_candidates.append(candidate)

        if len(name_candidates) == 2:
            break

    # -------------------------------------------------
    # Assign names according to OCR order
    # -------------------------------------------------

    sender_name = (
        name_candidates[0]
        if len(name_candidates) >= 1
        else None
    )

    receiver_name = (
        name_candidates[1]
        if len(name_candidates) >= 2
        else None
    )

    return sender_name, receiver_name

# =========================================================
# TRANSACTION REFERENCE
# =========================================================

def clean_reference_candidate(value: str) -> Optional[str]:
    if not value:
        return None

    value = re.sub(r"[^A-Za-z0-9]", "", value)

    noise = {
        "E", "P", "SCAN", "SCANN",
        "REFERENCE", "TRANSACTION",
        "ID", "NO"
    }

    if value.upper() in noise:
        return None

    if len(value) < 8:
        return None

    if not re.search(r"\d", value):
        return None

    return value


def extract_transaction_ref(text: str) -> Optional[str]:
    normalized = normalize_text(text)

    label_pattern = (
        r"(?:เลขที่รายการ|เลขที่อ้างอิง|รหัสอ้างอิง|"
        r"หมายเลขการทำรายการ|หมายเลขรายการ|"
        r"Reference\s*(?:No\.?)?|"
        r"Transaction\s*(?:ID|No\.?)?)"
    )

    # ตรวจข้อความหลังป้ายกำกับในบรรทัดเดียวกัน
    pattern = re.compile(
        label_pattern +
        r"\s*[:：]?\s*"
        r"([A-Za-z0-9][A-Za-z0-9-]{7,})",
        re.IGNORECASE
    )

    for match in pattern.finditer(normalized):
        candidate = clean_reference_candidate(match.group(1))

        if candidate:
            return candidate

    # ตรวจบรรทัดถัดไป
    lines = [
        line.strip()
        for line in normalized.splitlines()
        if line.strip()
    ]

    for index, line in enumerate(lines):
        if line_has_label(line, REFERENCE_LABELS):

            for label in REFERENCE_LABELS:
                match = re.search(
                    re.escape(label),
                    line,
                    re.IGNORECASE
                )

                if match:
                    candidate = clean_reference_candidate(
                        line[match.end():]
                    )

                    if candidate:
                        return candidate

            for next_index in range(
                index + 1,
                min(index + 6, len(lines))
            ):
                candidate = clean_reference_candidate(
                    lines[next_index]
                )

                if candidate:
                    return candidate

    return None


# =========================================================
# VALIDATION
# =========================================================

def validate_amount(amount) -> bool:
    if amount is None:
        return False

    try:
        value = float(amount)
        return 0 < value < 100000000

    except (ValueError, TypeError):
        return False


def validate_date(date_value: Optional[str]) -> bool:
    if not date_value:
        return False

    try:
        parsed = datetime.strptime(date_value, "%Y-%m-%d")
        return 2000 <= parsed.year <= 2100

    except ValueError:
        return False


def validate_time(time_value: Optional[str]) -> bool:
    if not time_value:
        return False

    try:
        datetime.strptime(time_value, "%H:%M")
        return True

    except ValueError:
        return False


# =========================================================
# MAIN EXTRACTOR
# =========================================================

def extract_slip_data(ocr_result: dict) -> dict:
    """
    Extract structured data from OCR result.

    Supports:
    KBank, Krungthai, Bangkok Bank, ttb,
    TrueMoney and other configured providers.

    transferDate is always Gregorian YYYY-MM-DD.
    rawDateText preserves the date text from OCR.
    """

    if not isinstance(ocr_result, dict):
        raise ValueError("OCR result must be a dictionary.")

    if not ocr_result.get("success"):
        raise ValueError("OCR processing was unsuccessful.")

    raw_text = normalize_text(
        ocr_result.get("raw_text", "")
    )

    if not raw_text:
        raw_text = normalize_text(
            "\n".join(
                item.get("text", "")
                for item in ocr_result.get("lines", [])
                if isinstance(item, dict)
            )
        )

    if not raw_text:
        raise ValueError("No OCR text found.")

    bank_name = extract_bank_name(raw_text)
    amount = extract_amount(raw_text)

    date_details = extract_datetime_details(raw_text)

    sender_name, receiver_name = extract_names(raw_text)

    transaction_ref = extract_transaction_ref(raw_text)

    missing_fields = []
    invalid_fields = []
    missing_name_fields = []

    if bank_name is None:
        missing_fields.append("bankName")

    if amount is None:
        missing_fields.append("amount")
    elif not validate_amount(amount):
        invalid_fields.append("amount")

    if date_details["transferDate"] is None:
        missing_fields.append("transferDate")
    elif not validate_date(date_details["transferDate"]):
        invalid_fields.append("transferDate")

    if date_details["transferTime"] is not None:
        if not validate_time(date_details["transferTime"]):
            invalid_fields.append("transferTime")

    if transaction_ref is None:
        missing_fields.append("transactionRef")

    if sender_name is None:
        missing_name_fields.append("senderName")

    if receiver_name is None:
        missing_name_fields.append("receiverName")

    has_problem = bool(
        missing_fields
        or invalid_fields
        or missing_name_fields
    )

    return {
        "bankName": bank_name,
        "amount": amount,

        # วันที่มาตรฐานสำหรับฐานข้อมูล
        "transferDate": date_details["transferDate"],

        # เวลา
        "transferTime": date_details["transferTime"],

        # ข้อมูลปีและปฏิทิน
        "rawDateText": date_details["rawDateText"],
        "calendarType": date_details["calendarType"],
        "buddhistYear": date_details["buddhistYear"],
        "gregorianYear": date_details["gregorianYear"],

        # ชื่อบัญชี
        "senderName": sender_name,
        "receiverName": receiver_name,

        # เลขอ้างอิง
        "transactionRef": transaction_ref,

        # Confidence จาก OCR
        "ocrConfidence": ocr_result.get("confidence", 0),

        # สถานะการดึงข้อมูล ไม่ใช่สถานะยืนยันการจ่ายเงิน
        "ocrStatus": (
            "ReviewRequired"
            if has_problem
            else "Success"
        ),

        "missingFields": missing_fields,
        "invalidFields": invalid_fields,
        "missingNameFields": missing_name_fields,

        "rawText": raw_text
    }
