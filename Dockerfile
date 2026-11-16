
FROM node:22-bookworm-slim

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1

WORKDIR /app


# Install Python, OpenCV, Chromium libraries and Thai fonts
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-venv unzip \
    libglib2.0-0 libgl1 libgomp1 \
    libnspr4 libnss3 \
    libatk1.0-0 libatk-bridge2.0-0 \
    libcups2 libdrm2 libdbus-1-3 \
    libxkbcommon0 libatspi2.0-0 \
    libxcomposite1 libxdamage1 libxfixes3 \
    libxrandr2 libgbm1 libasound2 \
    libcairo2 libpango-1.0-0 libpangocairo-1.0-0 \
    libgdk-pixbuf-2.0-0 \
    fonts-noto-core fonts-noto-extra fonts-thai-tlwg \
    && fc-cache -f -v \
    && rm -rf /var/lib/apt/lists/*

# Install Node.js dependencies
COPY package*.json ./
RUN npm ci

# Install Python dependencies in a dedicated virtual environment
COPY requirements.txt ./
RUN python3 -m venv /opt/ocr-venv \
    && /opt/ocr-venv/bin/pip install --no-cache-dir --upgrade pip \
    && /opt/ocr-venv/bin/pip install --no-cache-dir -r requirements.txt

# Copy backend source code
COPY . .

ENV PYTHON_COMMAND=/opt/ocr-venv/bin/python

EXPOSE 5000

CMD ["npm", "start"]
