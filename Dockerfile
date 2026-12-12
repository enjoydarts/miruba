FROM golang:1.24.10-bookworm AS build
WORKDIR /src
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ ./
RUN CGO_ENABLED=0 go build -trimpath -o /out/marketd ./cmd/marketd

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /state /backup \
    && chown 10001:10001 /state /backup
WORKDIR /app
COPY --from=build /out/marketd .
COPY config/ config/
COPY storage/ storage/
COPY fixtures/board/ fixtures/board/
USER 10001:10001
ENTRYPOINT ["/app/marketd"]
CMD ["serve"]
