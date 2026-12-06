FROM nginx:1.30.8-alpine

COPY render-nginx.conf.template /etc/nginx/templates/default.conf.template
COPY render-auth.sh /docker-entrypoint.d/15-triptrace-auth.sh
COPY routes.conf /etc/nginx/triptrace-routes.conf
COPY *.html driver.js passenger.js /usr/share/nginx/html/
COPY assets /usr/share/nginx/html/assets
COPY css /usr/share/nginx/html/css
COPY js /usr/share/nginx/html/js
COPY demo /usr/share/nginx/html/demo
RUN chmod +x /docker-entrypoint.d/15-triptrace-auth.sh
