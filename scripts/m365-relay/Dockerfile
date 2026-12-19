FROM python:3.12-slim
WORKDIR /app
RUN pip install --no-cache-dir aiosmtpd
COPY server.py /app/server.py
EXPOSE 2525 31079
CMD ["python", "/app/server.py"]
