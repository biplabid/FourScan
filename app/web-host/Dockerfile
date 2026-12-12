# FourScan Web: the static Expo web export (dist/) served by nginx on Cloud Run.
# Build dist/ first (see README in this folder), then deploy this folder.
FROM nginx:1.29-alpine

# nginx's entrypoint fills ${PORT} (set by Cloud Run) into the template at start-up.
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY dist/ /usr/share/nginx/html/

ENV PORT=8080
