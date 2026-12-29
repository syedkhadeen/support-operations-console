// Tests write freely, so they always run in their own database next to the configured one.
const url = new URL(process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5544/support");
export const adminUrl = url.toString();
url.pathname = "/support_test";
process.env.DATABASE_URL = url.toString();
process.env.DAILY_RUN_CAP = "1000000";
