# AI PROJECT CONTEXT — Platform Admin

## Tổng quan
(app này là gì, cho ai, giải quyết gì)

## Kiến trúc
React + shadcn/ui + Cloudflare Worker (Hono) + D1 (PLATFORM_DB + CUSTOMER_DB) + R2. Single-tenant.

## Trạng thái
- Mới scaffold. Chưa build UI/route.

## Việc tiếp
1. npm install + npx shadcn init
2. wrangler d1 create platform-admin-platform / platform-admin-customer → điền database_id
3. Build theo BRD (PHA 5).
