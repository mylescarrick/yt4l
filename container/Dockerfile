FROM denoland/deno:bin-2.5.6 AS deno
FROM python:3.13-slim
COPY --from=deno /deno /usr/local/bin/deno
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt
RUN useradd --create-home downloader
COPY server.py /app/server.py
USER downloader
EXPOSE 8080
CMD ["python", "/app/server.py"]
