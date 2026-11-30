# Flame Cache 🔥

Flame Cache is a small, educational Redis-inspired cache. It demonstrates expiration, persistence, crash recovery, cache invalidation events, rate limiting, consistent-hash sharding, and system measurements. It is **not** a production cache.

## What is included

- REST API and responsive web dashboard
- In-memory cache with TTL, LRU-style eviction and an atomic JSON snapshot
- Optional DynamoDB persistence (automatically used when `DYNAMODB_TABLE` is set)
- Simulated distributed nodes with rendezvous-hash routing, failure and rebalance controls
- Event bus that records invalidation messages, including configurable delivery delay
- Per-IP fixed-window rate limiter
- Benchmark script and experiment controls
- CloudFormation template for free-tier-aware AWS deployment using VPC, EC2, Lambda, S3 and DynamoDB

## Run locally

```powershell
npm install
npm run dev
```

Open `http://localhost:3000`. The API is available at `/api` and health information at `/health`.

Create an account on the sign-in screen to access the dashboard. Accounts share
the same cache and are stored as salted password hashes in `data/accounts.json`
(or `ACCOUNTS_FILE`); active sessions are kept in memory and end on restart.
The publicly deployed HTTP site does not encrypt credentials in transit. Use
unique demo passwords and sample data only; HTTPS is required for real credentials.
The scripts and API examples below do not currently sign in and therefore need
an authenticated session cookie before they can access protected API routes.

## Useful API calls

```powershell
# Store a value for one minute
Invoke-RestMethod -Method Put http://localhost:3000/api/keys/greeting -ContentType application/json -Body '{"value":{"message":"hello"},"ttlSeconds":60}'

# Retrieve it
Invoke-RestMethod http://localhost:3000/api/keys/greeting

# List / search keys
Invoke-RestMethod 'http://localhost:3000/api/keys?search=greet'

# Simulate a failed node then recover it
Invoke-RestMethod -Method Post http://localhost:3000/api/cluster/nodes/node-b/fail
Invoke-RestMethod -Method Post http://localhost:3000/api/cluster/nodes/node-b/recover
```

## Experiments

Run `npm run seed` and `npm run benchmark`. The simulated nodes show routing assignments, not independent storage or availability. Messages record delivery delays but do not invalidate separate caches. The benchmark reports successful throughput and request latency; rate-limited requests are shown separately.

## AWS architecture (free tier focused)

The template in `infra/template.yaml` provisions:

| Service | Responsibility |
|---|---|
| VPC + public subnet | isolated network for the prototype EC2 host |
| EC2 (t3.micro) | dashboard and Node API |
| DynamoDB (on-demand) | persistent values and recovery source |
| Lambda | scheduled/HTTP-ready maintenance endpoint |
| S3 | optional dashboard assets, experiment exports and artifacts |

### Current deployment

The existing EC2 instance serves the dashboard and uses the `flame-cache-values`
DynamoDB table in `ap-southeast-2`. The `flame-cache-export` Lambda function can
be invoked manually to scan the table and write a JSON experiment export under
`exports/` in the private artifact bucket. The scan is not a point-in-time backup:
concurrent changes can appear inconsistently. Exports can contain cache values.
The Lambda is not scheduled automatically.

To invoke it, run `aws lambda invoke --region ap-southeast-2 --function-name flame-cache-export response.json`.

### Alternative CloudFormation starting point

1. Install and configure the AWS CLI with your own free-tier-account credentials.
2. Package the Lambda (`Compress-Archive -Path src\*,package.json -DestinationPath lambda.zip`).
3. Upload `lambda.zip` to a private S3 deployment bucket, then provide its bucket/key to the stack parameters. The current Lambda is a health-check placeholder; it is not scheduled automatically.
4. Deploy `infra/template.yaml` through CloudFormation, choosing a restrictive `AllowedCidr` (your public IP `/32`).
5. SSH to EC2, clone this repository, set `DYNAMODB_TABLE` to the stack output, and run `npm ci && npm start`.

Before deployment, update the AMI parameter to a current Amazon Linux 2023 image for your region. AWS free-tier eligibility and pricing change, so check the AWS console cost estimate and create a budget alert first.

## Environment variables

`PORT` (default `3000`), `CACHE_MAX_ITEMS` (default `1000`), `DATA_FILE` (default `data/flame-cache.json`), `DYNAMODB_TABLE`, `AWS_REGION`, `RATE_LIMIT_PER_MINUTE` (default `120`).
