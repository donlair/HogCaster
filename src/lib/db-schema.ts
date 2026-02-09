export const T = {
  ADMIN_CONFIG: "hogcaster_admin_config",
  POSTHOG_CONNECTIONS: "hogcaster_posthog_connections",
  RESEND_CONNECTIONS: "hogcaster_resend_connections",
  SUBSCRIPTIONS: "hogcaster_subscriptions",
  BROADCASTS: "hogcaster_broadcasts",
  BROADCAST_RUNS: "hogcaster_broadcast_runs",
  BROADCAST_SENDS: "hogcaster_broadcast_sends",
  WEBHOOK_EVENTS: "hogcaster_webhook_events",
  SOFT_BOUNCES: "hogcaster_soft_bounces",
  APP_SECRETS: "hogcaster_app_secrets",
} as const;

export const F = {
  CLAIM_PENDING_BROADCAST_SENDS: "hogcaster_claim_pending_broadcast_sends",
  UPDATE_SENT_BROADCAST_SENDS: "hogcaster_update_sent_broadcast_sends",
  VAULT_CREATE_SECRET: "hogcaster_vault_create_secret",
  VAULT_READ_SECRET: "hogcaster_vault_read_secret",
  VAULT_UPDATE_SECRET: "hogcaster_vault_update_secret",
  INCREMENT_BROADCAST_STATS: "hogcaster_increment_broadcast_stats",
  TRIGGER_UPDATE_BROADCAST_STATS: "hogcaster_trigger_update_broadcast_stats",
  UPDATE_UPDATED_AT_COLUMN: "hogcaster_update_updated_at_column",
} as const;
