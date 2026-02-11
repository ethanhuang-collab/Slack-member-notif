require("dotenv").config();

const { createClient } = require("@supabase/supabase-js");
const { WebClient } = require("@slack/web-api");

// ── Environment ──────────────────────────────────────────────────────────────
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;
const SLACK_TOKEN = process.env.SLACK_TOKEN;

if (!SUPABASE_URL || !SUPABASE_KEY || !SLACK_TOKEN) {
  console.error("❌ Missing required environment variables (SUPABASE_URL, SUPABASE_KEY, SLACK_TOKEN)");
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);
const slack = new WebClient(SLACK_TOKEN);

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Build the DM message for an alert.
 *
 * If alert.custom_message is set, replace template variables:
 *   {target}    → channel name or "workspace"
 *   {count}     → current member count
 *   {threshold} → the alert threshold
 *
 * Otherwise fall back to the default message.
 */
function buildMessage(alert, currentCount) {
  if (alert.custom_message && alert.custom_message.trim() !== "") {
    return alert.custom_message
      .replace(/\{target\}/g, alert.target)
      .replace(/\{count\}/g, String(currentCount))
      .replace(/\{threshold\}/g, String(alert.threshold));
  }

  return (
    `🎉 *Milestone Alert*\n` +
    `*${alert.target}* just hit *${currentCount}* members (threshold: ${alert.threshold})\n` +
    `Alert type: ${alert.alert_type}`
  );
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log("🔔 Milestone Alerts Check starting...");

  // 1. Fetch latest member count per channel
  const { data: counts, error: countsError } = await supabase.rpc("get_latest_counts").select("*");

  let countMap = {};

  if (countsError) {
    // Fallback: raw query via the table if the RPC doesn't exist
    const { data: raw, error: rawError } = await supabase
      .from("member_tracking")
      .select("channel_name, member_count, recorded_at")
      .order("recorded_at", { ascending: false });

    if (rawError) {
      console.error("❌ Failed to fetch member counts:", rawError.message);
      process.exit(1);
    }

    // Deduplicate — keep only the first (most recent) row per channel_name
    for (const row of raw) {
      if (!countMap[row.channel_name]) {
        countMap[row.channel_name] = row.member_count;
      }
    }
  } else {
    for (const row of counts) {
      countMap[row.channel_name] = row.member_count;
    }
  }

  const channelCount = Object.keys(countMap).length;
  console.log(`📊 Fetched latest counts for ${channelCount} channel${channelCount !== 1 ? "s" : ""}`);

  // 2. Fetch all actionable alerts
  const { data: alerts, error: alertsError } = await supabase
    .from("milestone_alerts")
    .select("*")
    .eq("enabled", true)
    .or("fired.eq.false,alert_type.eq.recurring");

  if (alertsError) {
    console.error("❌ Failed to fetch alerts:", alertsError.message);
    process.exit(1);
  }

  console.log(`📋 Found ${alerts.length} actionable alert${alerts.length !== 1 ? "s" : ""}`);

  if (alerts.length === 0) {
    console.log("✅ No actionable alerts. Exiting.");
    return;
  }

  let sentCount = 0;

  // 3. Evaluate each alert
  for (const alert of alerts) {
    const currentCount = countMap[alert.target];

    // No data for this target → skip silently
    if (currentCount === undefined) {
      console.log(`  ⏭ Alert #${alert.id}: no data for "${alert.target}" → skipping`);
      continue;
    }

    // ── once alerts ──────────────────────────────────────────────────────
    if (alert.alert_type === "once" && !alert.fired) {
      if (currentCount >= alert.threshold) {
        const message = buildMessage(alert, currentCount);
        const hasCustom = alert.custom_message && alert.custom_message.trim() !== "";

        try {
          await slack.chat.postMessage({
            channel: alert.notify_user_id,
            text: message,
          });
          console.log(
            `  ✓ Alert #${alert.id}: ${alert.target} >= ${alert.threshold} → sending DM to ${alert.notify_user_id}${hasCustom ? " (custom message)" : ""}`
          );
          sentCount++;
        } catch (err) {
          console.error(`  ✗ Alert #${alert.id}: Slack DM failed — ${err.message}`);
          continue; // don't mark as fired if DM failed
        }

        // Mark as fired
        const { error: updateErr } = await supabase
          .from("milestone_alerts")
          .update({ fired: true })
          .eq("id", alert.id);

        if (updateErr) {
          console.error(`  ⚠ Alert #${alert.id}: failed to update fired flag — ${updateErr.message}`);
        }
      } else {
        console.log(
          `  ⏭ Alert #${alert.id}: ${alert.target} (${currentCount}) < threshold (${alert.threshold}) → skipping`
        );
      }
    }

    // ── recurring alerts ─────────────────────────────────────────────────
    if (alert.alert_type === "recurring") {
      const shouldFire =
        currentCount >= alert.threshold &&
        (alert.last_notified_count === null || alert.last_notified_count < alert.threshold);

      if (shouldFire) {
        const message = buildMessage(alert, currentCount);
        const hasCustom = alert.custom_message && alert.custom_message.trim() !== "";

        try {
          await slack.chat.postMessage({
            channel: alert.notify_user_id,
            text: message,
          });
          console.log(
            `  ✓ Alert #${alert.id}: ${alert.target} >= ${alert.threshold} → sending DM to ${alert.notify_user_id}${hasCustom ? " (custom message)" : ""}`
          );
          sentCount++;
        } catch (err) {
          console.error(`  ✗ Alert #${alert.id}: Slack DM failed — ${err.message}`);
          continue;
        }

        // Update last_notified_count
        const { error: updateErr } = await supabase
          .from("milestone_alerts")
          .update({ last_notified_count: currentCount })
          .eq("id", alert.id);

        if (updateErr) {
          console.error(`  ⚠ Alert #${alert.id}: failed to update last_notified_count — ${updateErr.message}`);
        }
      } else {
        const reason =
          currentCount < alert.threshold
            ? `${alert.target} (${currentCount}) < threshold (${alert.threshold})`
            : `already notified at ${alert.last_notified_count}`;
        console.log(`  ⏭ Alert #${alert.id}: ${reason} → skipping`);
      }
    }
  }

  console.log(`✅ Done. Sent ${sentCount} notification${sentCount !== 1 ? "s" : ""}.`);
}

main().catch((err) => {
  console.error("❌ Unexpected error:", err);
  process.exit(1);
});
