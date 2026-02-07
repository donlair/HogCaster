# Send-Batch Load Calibration

As of **February 7, 2026**.

## Scope

Profiles run against local Supabase using:

- `claim_pending_broadcast_sends` RPC
- parallel workers updating claimed rows to `sent`
- temporary seeded broadcast + `broadcast_sends` rows

Script used:

```sh
bun run test:load:db
```

## Results

### 50k sends

| Workers | Claim Limit | Throughput (rows/sec) | Claim p95 (ms) | Update p95 (ms) |
|---|---:|---:|---:|---:|
| 10 | 100 | 6591.96 | 21.72 | 281.38 |

### 100k sends

| Workers | Claim Limit | Throughput (rows/sec) | Claim p95 (ms) | Update p95 (ms) |
|---|---:|---:|---:|---:|
| 10 | 100 | 5946.36 | 23.47 | 304.19 |
| 12 | 100 | 4763.04 | 103.02 | 405.00 |
| 15 | 100 | 4690.43 | 124.11 | 490.96 |
| 20 | 100 | 6273.53 | 239.24 | 261.59 |

## Recommendation

Use conservative defaults for stable contention:

- `INNGEST_SEND_BATCH_CONCURRENCY=10`
- `INNGEST_SEND_BATCH_THROTTLE_LIMIT=5`
- `INNGEST_SEND_BATCH_THROTTLE_PERIOD=1s`

Rationale:

- `10` workers gives strong throughput with low claim p95.
- `20` workers improves throughput modestly but increases claim p95 sharply.
- `12` and `15` were worse than `10` on both throughput and latency in this run set.

## Next Validation

1. Repeat the same matrix in staging with realistic webhook churn and provider-side backoff.
2. Track queue drain time and p95 claim latency over at least 3 runs before raising concurrency above `10`.
