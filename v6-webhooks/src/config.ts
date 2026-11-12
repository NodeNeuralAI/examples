const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name} (see .env.example)`);
  return value;
};

// Functions, not values: importing a module never fails because a variable it doesn't use is missing.
export const config = {
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  // The previous secret is optional: set it only while you rotate, then remove it.
  webhookSecrets: () => [required('REPLICATE_WEBHOOK_SECRET'), process.env.REPLICATE_WEBHOOK_SECRET_PREVIOUS].filter((s): s is string => !!s),
  bucket: () => required('S3_BUCKET'),
  // Replicate must be able to reach this: your domain, or a tunnel while developing
  webhookUrl: () => `${required('PUBLIC_URL').replace(/\/$/, '')}/webhooks/replicate`,
  port: Number(process.env.PORT ?? 3000),
};
