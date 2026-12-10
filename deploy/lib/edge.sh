# shellcheck shell=bash

public_ipv4() {
	local ip=""
	ip="$(curl -fsS --max-time 3 \
		http://169.254.169.254/metadata/v1/interfaces/public/0/ipv4/address || true)"
	if [[ ! "$ip" =~ ^[0-9]+(\.[0-9]+){3}$ ]]; then
		ip="$(curl -4 -fsS --max-time 10 https://api.ipify.org || true)"
	fi
	[[ "$ip" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || die "The public IPv4 address is unknown."
	printf '%s' "$ip"
}

assert_dns() {
	local public dns
	public="$(public_ipv4)"
	dns="$(getent ahostsv4 "$APP_HOST" | awk '{print $1}')"
	[[ -n "$dns" ]] || die "${APP_HOST} has no IPv4 address."
	printf '%s\n' "$dns" | grep -Fxq "$public" ||
		die "${APP_HOST} does not point at ${public}."
}

configure_ufw() {
	ufw allow OpenSSH
	ufw allow 80/tcp
	ufw allow 443/tcp
	ufw --force enable
}

render_nginx() {
	local src="$1"
	local dest="/etc/nginx/sites-available/lantern.conf"
	[[ -d /etc/nginx/sites-available && -d /etc/nginx/sites-enabled ]] ||
		die "nginx site directories are missing."
	sed -e "s/lantern\\.example\\.com/${APP_HOST}/g" "$src" >"${dest}.new"
	mv "${dest}.new" "$dest"
	ln -sfn "$dest" /etc/nginx/sites-enabled/lantern.conf
	rm -f /etc/nginx/sites-enabled/default
	nginx -t
	systemctl enable nginx
	if systemctl is-active --quiet nginx; then
		systemctl reload nginx
	else
		systemctl start nginx
	fi
}

write_tls_options() {
	install -d /etc/letsencrypt
	if [[ ! -f /etc/letsencrypt/options-ssl-nginx.conf ]]; then
		cat >/etc/letsencrypt/options-ssl-nginx.conf <<'EOF'
ssl_session_cache shared:le_nginx_SSL:10m;
ssl_session_timeout 1d;
ssl_session_tickets off;
ssl_protocols TLSv1.2 TLSv1.3;
EOF
	fi
	if [[ ! -f /etc/letsencrypt/ssl-dhparams.pem ]]; then
		log "Generating Diffie-Hellman parameters."
		openssl dhparam -out /etc/letsencrypt/ssl-dhparams.pem 2048
	fi
}

issue_certificate() {
	if [[ -f "/etc/letsencrypt/live/${APP_HOST}/fullchain.pem" &&
		-f "/etc/letsencrypt/live/${APP_HOST}/privkey.pem" ]]; then
		log "Keeping the existing TLS certificate."
		return 0
	fi
	install -d /var/www/certbot
	certbot certonly --webroot -w /var/www/certbot \
		-d "$APP_HOST" \
		--agree-tos --email "$CERTBOT_EMAIL" \
		--non-interactive --keep-until-expiring
	install -d /etc/letsencrypt/renewal-hooks/deploy
	if [[ ! -f /etc/letsencrypt/renewal-hooks/deploy/reload-nginx ]]; then
		cat >/etc/letsencrypt/renewal-hooks/deploy/reload-nginx <<'EOF'
#!/bin/sh
systemctl reload nginx
EOF
		chmod 755 /etc/letsencrypt/renewal-hooks/deploy/reload-nginx
	fi
}

configure_nginx() {
	local site="/etc/nginx/sites-available/lantern.conf"
	if [[ -f "/etc/letsencrypt/live/${APP_HOST}/fullchain.pem" &&
		-f "$site" ]] && grep -q 'ssl_certificate ' "$site"; then
		log "Keeping the existing Nginx site."
		nginx -t
		systemctl enable nginx
		if systemctl is-active --quiet nginx; then
			systemctl reload nginx
		else
			systemctl start nginx
		fi
		return 0
	fi
	if [[ ! -f "/etc/letsencrypt/live/${APP_HOST}/fullchain.pem" ]]; then
		render_nginx "${SOURCE_ROOT}/deploy/nginx/lantern-bootstrap.conf"
		issue_certificate
	fi
	write_tls_options
	render_nginx "${SOURCE_ROOT}/deploy/nginx/lantern.conf"
}

wait_public() {
	local code
	code="$(curl -sS --max-time 20 --resolve "${APP_HOST}:443:127.0.0.1" \
		-o /dev/null -w '%{http_code}' "https://${APP_HOST}/admin" || true)"
	[[ "$code" =~ ^[23] ]] || die "https://${APP_HOST}/admin returned ${code}."
}
