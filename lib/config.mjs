// Fail-fast configuration. Missing or mixed (test vs live) settings stop the function at startup.
const REQUIRED = ['APP_ENV', 'DATABASE_URL', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET', 'STATUS_TOKEN_SECRET', 'SITE_URL'];

export function loadConfig(env = process.env) {
  const missing = REQUIRED.filter((k) => !env[k]);
  if (missing.length) throw new Error(`Missing required configuration: ${missing.join(', ')}`);
  const appEnv = env.APP_ENV;
  if (!['development', 'staging', 'production'].includes(appEnv)) throw new Error('APP_ENV must be development, staging or production');
  const keyId = env.RAZORPAY_KEY_ID;
  const live = keyId.startsWith('rzp_live_'), test = keyId.startsWith('rzp_test_');
  if (!live && !test) throw new Error('RAZORPAY_KEY_ID must start with rzp_test_ or rzp_live_');
  if (appEnv === 'production' && !live) throw new Error('Refusing to start: production requires a live Razorpay key');
  if (appEnv !== 'production' && live) throw new Error('Refusing to start: live Razorpay key outside production');
  if (appEnv === 'production' && env.PAYMENTS_LIVE_AUTHORIZED !== 'yes-i-have-release-approval') {
    throw new Error('Refusing to start in production without explicit release authorization (PAYMENTS_LIVE_AUTHORIZED)');
  }
  if (appEnv === 'production' && !env.RAZORPAY_ACCOUNT_ID) throw new Error('RAZORPAY_ACCOUNT_ID is required in production (webhook account check)');
  if (env.STATUS_TOKEN_SECRET.length < 32) throw new Error('STATUS_TOKEN_SECRET must be at least 32 characters');
  if (appEnv === 'production' && !env.SITE_URL.startsWith('https://')) throw new Error('SITE_URL must be https in production');
  return Object.freeze({
    appEnv, databaseUrl: env.DATABASE_URL, keyId, keySecret: env.RAZORPAY_KEY_SECRET,
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET, statusTokenSecret: env.STATUS_TOKEN_SECRET,
    accountId: env.RAZORPAY_ACCOUNT_ID || null, siteUrl: env.SITE_URL.replace(/\/$/, ''),
    paymentsEnabled: env.PAYMENTS_ENABLED === 'true',
  });
}
