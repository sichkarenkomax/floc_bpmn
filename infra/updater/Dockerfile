FROM python:3.12-alpine

# docker CLI + compose нужны, чтобы запускать scripts/update.sh с хостовым Docker.
# curl нужен самому update.sh: в python:3.12-alpine его нет («curl: command
# not found» — обновление из интерфейса падало на скачивании релиза).
RUN apk add --no-cache docker-cli docker-cli-compose bash curl

COPY scripts/updater.py /app/updater.py

EXPOSE 8090

CMD ["python", "/app/updater.py", "serve"]
