"""Chạy backend: python run.py

Cổng lấy từ biến môi trường PORT (mặc định 7860, đúng cổng Hugging Face Spaces yêu cầu),
host lấy từ API_HOST (mặc định 0.0.0.0).
"""
import uvicorn

from app.config import get_settings

if __name__ == "__main__":
    s = get_settings()
    uvicorn.run("app.main:app", host=s.api_host, port=s.port, reload=False, proxy_headers=True,
                forwarded_allow_ips="*")
