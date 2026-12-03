#!/bin/sh

#
# Copyright (C) 2024 Nethesis S.r.l.
# SPDX-License-Identifier: GPL-2.0-only
#

js_quote() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e "s/'/\\\\'/g"
}

asset_extension() {
  content_type=$(sed -n 's/^ *[Cc][Oo][Nn][Tt][Ee][Nn][Tt]-[Tt][Yy][Pp][Ee]: *\([^;]*\).*/\1/p' "$1" | tail -n 1 | tr -d '\r ' | tr 'A-Z' 'a-z')
  case "$content_type" in
    image/svg+xml) echo svg; return ;;
    image/png) echo png; return ;;
    image/jpeg|image/jpg|image/pjpeg) echo jpg; return ;;
    image/webp) echo webp; return ;;
    image/x-icon|image/vnd.microsoft.icon|image/ico|image/icon) echo ico; return ;;
  esac
  url_path=${2%%[?#]*}
  url_path=${url_path##*/}
  case "$url_path" in
    *.*) url_extension=$(printf '%s' "${url_path##*.}" | tr 'A-Z' 'a-z') ;;
    *) url_extension= ;;
  esac
  case "$url_extension" in
    svg|png|webp|ico) echo "$url_extension" ;;
    jpg|jpeg) echo jpg ;;
    *) echo "$3" ;;
  esac
}

download_asset() {
  saved_asset=
  headers="$2.headers"
  if /usr/bin/wget -S --timeout=60 "$1" -O "$2.download" 2>"$headers"; then
    saved_asset="$2.$(asset_extension "$headers" "$1" "$3")"
    if mv -f "$2.download" "$saved_asset"; then
      cat "$headers" >&2
      rm -f "$headers"
      [ "$saved_asset" = "$2.$3" ] || [ -n "$4" ] || rm -f "$2.$3"
      saved_asset="/${saved_asset##*/}"
      return 0
    fi
  fi
  cat "$headers" >&2
  rm -f "$2.download" "$headers"
  saved_asset=
  return 1
}

NAVBAR_LOGO_FILE=
NAVBAR_LOGO_DARK_FILE=
LOGIN_LOGO_FILE=
LOGIN_LOGO_DARK_FILE=
FAVICON_FILE=
LOGIN_BACKGROUND_FILE=

if [ -n "$NAVBAR_LOGO_URL" ]; then
  if download_asset "$NAVBAR_LOGO_URL" /app/public/navbar_logo svg; then NAVBAR_LOGO_FILE=$saved_asset; else rm -f /app/public/navbar_logo.svg; NAVBAR_LOGO_URL=; fi
fi

if [ -n "$NAVBAR_LOGO_DARK_URL" ]; then
  if download_asset "$NAVBAR_LOGO_DARK_URL" /app/public/navbar_logo_dark svg; then NAVBAR_LOGO_DARK_FILE=$saved_asset; else rm -f /app/public/navbar_logo_dark.svg; NAVBAR_LOGO_DARK_URL=; fi
fi

if [ -n "$LOGIN_LOGO_URL" ]; then
  if download_asset "$LOGIN_LOGO_URL" /app/public/login_logo svg; then LOGIN_LOGO_FILE=$saved_asset; else rm -f /app/public/login_logo.svg; LOGIN_LOGO_URL=; fi
fi

if [ -n "$LOGIN_LOGO_DARK_URL" ]; then
  if download_asset "$LOGIN_LOGO_DARK_URL" /app/public/login_logo_dark svg; then LOGIN_LOGO_DARK_FILE=$saved_asset; else rm -f /app/public/login_logo_dark.svg; LOGIN_LOGO_DARK_URL=; fi
fi

if [ -n "$FAVICON_URL" ]; then
  if download_asset "$FAVICON_URL" /app/public/favicon ico keep; then
    FAVICON_FILE=$saved_asset
    case "$FAVICON_FILE" in
      /favicon.png|/favicon.jpg|/favicon.webp) cp -f "/app/public$FAVICON_FILE" /app/public/favicon.ico ;;
    esac
  else
    FAVICON_URL=
  fi
fi

if [ -n "$LOGIN_BACKGROUND_URL" ]; then
  if download_asset "$LOGIN_BACKGROUND_URL" /app/public/login_background svg; then LOGIN_BACKGROUND_FILE=$saved_asset; else rm -f /app/public/login_background.svg; LOGIN_BACKGROUND_URL=; fi
fi

cat > /app/public/config/config.production.js<<EOF
window.CONFIG = {
  BRAND_NAME: '$(js_quote "${BRAND_NAME:-NethVoice}")',
  PRODUCT_NAME: '$(js_quote "${PRODUCT_NAME:-NethVoice CTI}")',
  MOBILE_APP_REBRANDING: '$(js_quote "${MOBILE_APP_REBRANDING:-false}")',
  COMPANY_NAME: '$(js_quote "${COMPANY_NAME:-Nethesis}")',
  COMPANY_SUBNAME: '$(js_quote "${COMPANY_SUBNAME:-CTI}")',
  COMPANY_URL: '$(js_quote "${COMPANY_URL:-https://www.nethesis.it/}")',
  NUMERIC_TIMEZONE: '$(date +'%z')',
  TIMEZONE: '${TIMEZONE:=UTC}',
  CHAT_ENABLED: '${CHAT_ENABLED:=false}',
EOF

if [ -z $VOICE_ENDPOINT ]; then
	cat >> /app/public/config/config.production.js<<EOF
  VOICE_ENDPOINT:
    window.location.hostname +
    (window.location.port ? ':' + window.location.port : '') +
    window.location.pathname,
EOF
else
	cat >> /app/public/config/config.production.js<<EOF
  VOICE_ENDPOINT: '$VOICE_ENDPOINT',
EOF
fi

if [ -z $API_ENDPOINT ]; then
	cat >> /app/public/config/config.production.js<<EOF
  API_ENDPOINT:
    window.location.hostname +
    (window.location.port ? ':' + window.location.port : '') +
    window.location.pathname,
EOF
else
	cat >> /app/public/config/config.production.js<<EOF
  API_ENDPOINT: '$API_ENDPOINT',
EOF
fi

if [ -z $API_SCHEME ]; then
	cat >> /app/public/config/config.production.js<<EOF
  API_SCHEME: window.location.protocol + '//',
EOF
else
	cat >> /app/public/config/config.production.js<<EOF
  API_SCHEME: '$API_SCHEME',
EOF
fi

if [ -z $WS_ENDPOINT ]; then
	cat >> /app/public/config/config.production.js<<EOF
  WS_ENDPOINT:
    'wss://' +
    window.location.hostname +
    (window.location.port ? ':' + window.location.port : '') +
    window.location.pathname +
    'ws',
EOF
else
	cat >> /app/public/config/config.production.js<<EOF
  WS_ENDPOINT: '$WS_ENDPOINT',
EOF
fi

cat >> /app/public/config/config.production.js<<EOF
  SIP_HOST: '${SIP_HOST:-127.0.0.1}',
EOF

cat >> /app/public/config/config.production.js<<EOF
  SIP_PORT: '${SIP_PORT:-5060}',
EOF

# Authentication method + SSO entry (provider-agnostic): with an external SSO
# method the login page shows a button navigating to SSO_LOGIN_URL.
cat >> /app/public/config/config.production.js<<EOF
  AUTHENTICATION_METHOD: '${AUTHENTICATION_METHOD:-password}',
  SSO_LOGIN_URL: '${SSO_LOGIN_URL:-/sso}',
  SSO_BUTTON_LABEL: '${SSO_BUTTON_LABEL:-}',
  SSO_IDP_NAME: '${SSO_IDP_NAME:-}',
  SSO_IDP_LOGO: '${SSO_IDP_LOGO:-}',
EOF

cat >> /app/public/config/config.production.js<<EOF
  FAVICON_URL: '$(js_quote "${FAVICON_URL:-}")',
  NAVBAR_LOGO_URL: '$(js_quote "${NAVBAR_LOGO_URL:-}")',
  NAVBAR_LOGO_DARK_URL: '$(js_quote "${NAVBAR_LOGO_DARK_URL:-}")',
  LOGIN_LOGO_URL: '$(js_quote "${LOGIN_LOGO_URL:-}")',
  LOGIN_LOGO_DARK_URL: '$(js_quote "${LOGIN_LOGO_DARK_URL:-}")',
  LOGIN_BACKGROUND_URL: '$(js_quote "${LOGIN_BACKGROUND_URL:-}")',
  FAVICON_FILE: '$FAVICON_FILE',
  NAVBAR_LOGO_FILE: '$NAVBAR_LOGO_FILE',
  NAVBAR_LOGO_DARK_FILE: '$NAVBAR_LOGO_DARK_FILE',
  LOGIN_LOGO_FILE: '$LOGIN_LOGO_FILE',
  LOGIN_LOGO_DARK_FILE: '$LOGIN_LOGO_DARK_FILE',
  LOGIN_BACKGROUND_FILE: '$LOGIN_BACKGROUND_FILE',
EOF


cat >> /app/public/config/config.production.js<<EOF
}

EOF

exec "$@"
