# Milestone Alerts Bot

A standalone Node.js service that monitors Slack workspace/channel member counts and sends DMs when configurable thresholds are crossed.

## How it works

1. Runs on a schedule (5 minutes past every hour via GitHub Actions)
2. Reads the latest member counts from the `member_tracking` table in Supabase
3. Compares counts against alert rules in the `milestone_alerts` table
4. Sends Slack DMs when thresholds are crossed
5. Updates alert state in Supabase so alerts don't re-fire incorrectly

## Alert types

| Type        | Behavior |
|-------------|----------|
| `once`      | Fires a single time when the threshold is reached, then marks `fired = true` |
| `recurring` | Fires each time the count crosses above the threshold (resets if count drops below) |

## Custom messages

Set `custom_message` on an alert to use your own DM text. Supported template variables:

| Variable      | Replaced with |
|---------------|---------------|
| `{target}`    | Channel name or `workspace` |
| `{count}`     | Current member count |
| `{threshold}` | The alert's threshold value |

**Example:** `"We hit our Q1 goal! {target} is at {count} 🎉"` → `"We hit our Q1 goal! workspace is at 500 🎉"`

If `custom_message` is empty or null, the default message is used.

## Setup

1. Copy `env.example.txt` to `.env` and fill in your values
2. `npm install`
3. `npm start`

## GitHub Actions

The workflow at `.github/workflows/check-alerts.yml` runs automatically. Add these secrets to your repo:

| Secret         | Value |
|----------------|-------|
| `SUPABASE_URL` | `https://lubtcpbxsasxlgldbdva.supabase.co` |
| `SUPABASE_KEY` | Your Supabase anon key |
| `SLACK_TOKEN`  | Your Slack bot token (needs `chat:write` scope) |
