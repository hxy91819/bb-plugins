# Reverse Proxy Guide (`remote-bridge`)

Keep your BB Server bound strictly to loopback (`127.0.0.1`). Expose **only** the `remote-bridge` plugin's HTTP prefix over HTTPS so the rest of the BB management API remains private.

## Security Checklist

- Forward only `/api/v1/plugins/remote-bridge/http/*` (never `/api/v1/*`).
- Enforce HTTPS (or a private encrypted tunnel such as WireGuard/Tailscale).
- Disable response buffering on the SSE endpoint (`/v1/events/stream`) so events flush immediately.
- Never log `Authorization` headers; `remote-bridge` rejects `?token=` query strings by design.
- Set a request body limit at or slightly above your plugin `maxUploadBytes` setting (default `50 MiB`).

## Caddy Example

```caddyfile
bb-bridge.example.com {
  @bridge path /api/v1/plugins/remote-bridge/http/*
  handle @bridge {
    reverse_proxy 127.0.0.1:38886 {
      flush_interval -1
    }
  }
  handle {
    respond "Not Found" 404
  }
}
```

## Nginx Example

```nginx
server {
    listen 8443 ssl http2;
    server_name bb-bridge.example.com;

    ssl_certificate     /etc/nginx/certs/bridge.crt;
    ssl_certificate_key /etc/nginx/certs/bridge.key;

    client_max_body_size 64m;

    location ^~ /api/v1/plugins/remote-bridge/http/ {
        proxy_pass http://127.0.0.1:38886;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Required for SSE (/v1/events/stream) and WebSocket (/v1/events/ws)
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
    }

    location / {
        return 404;
    }
}
```
