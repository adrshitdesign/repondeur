// Edge function "inbox" — reçoit les notifs (raccourci iPhone) et sert l'app.
// Auth : header "x-inbox-token" (ou ?token=) qui doit valoir le secret INBOX_TOKEN.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-inbox-token",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });

const clean = (v: unknown, max = 4000) =>
  (typeof v === "string" ? v : v == null ? "" : String(v)).trim().slice(0, max);

// "WhatsApp", "Messages", "com.apple.MobileSMS"… -> "whatsapp" | "messages"
const normApp = (v: string) => {
  const s = v.toLowerCase();
  if (s.includes("whatsapp")) return "whatsapp";
  if (s.includes("message") || s.includes("sms")) return "messages";
  return s || "autre";
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const url = new URL(req.url);
  const token = req.headers.get("x-inbox-token") ?? url.searchParams.get("token");
  if (!token || token !== Deno.env.get("INBOX_TOKEN")) {
    return json({ error: "unauthorized" }, 401);
  }

  const action = url.pathname.split("/").filter(Boolean).pop(); // inbox | count | done | snooze

  // Compteur, en texte brut pour le raccourci de rappel
  if (req.method === "GET" && action === "count") {
    const people = await pendingPeople();
    return new Response(String(people), {
      headers: { ...cors, "Content-Type": "text/plain" },
    });
  }

  // Liste des messages en attente
  if (req.method === "GET") {
    const { data, error } = await db
      .from("messages")
      .select("*")
      .eq("status", "pending")
      .order("received_at", { ascending: true })
      .limit(500);
    if (error) return json({ error: error.message }, 500);
    return json({ messages: data });
  }

  if (req.method !== "POST") return json({ error: "method" }, 405);
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return json({ error: "bad json" }, 400);
  }

  // Marquer une conversation comme répondue
  if (action === "done") {
    const { error } = await db
      .from("messages")
      .update({ status: "done", done_at: new Date().toISOString() })
      .eq("status", "pending")
      .eq("app", clean(body.app))
      .eq("sender", clean(body.sender, 200));
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  // Remettre à plus tard (heures)
  if (action === "snooze") {
    const hours = Math.min(Math.max(Number(body.hours) || 3, 1), 72);
    const until = new Date(Date.now() + hours * 3600_000).toISOString();
    const { error } = await db
      .from("messages")
      .update({ snooze_until: until })
      .eq("status", "pending")
      .eq("app", clean(body.app))
      .eq("sender", clean(body.sender, 200));
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true, until });
  }

  // Réception d'une notif depuis le raccourci
  const sender = clean(body.sender, 200);
  const text = clean(body.body);
  if (!sender && !text) return json({ error: "empty" }, 400);
  const { error } = await db.from("messages").insert({
    app: normApp(clean(body.app, 100)),
    sender: sender || "Inconnu",
    body: text,
    group_name: clean(body.subtitle, 200) || null,
  });
  if (error) return json({ error: error.message }, 500);
  return json({ ok: true });
});

async function pendingPeople() {
  const { data } = await db
    .from("messages")
    .select("app, sender, snooze_until")
    .eq("status", "pending");
  const now = Date.now();
  const set = new Set(
    (data ?? [])
      .filter((m) => !m.snooze_until || new Date(m.snooze_until).getTime() <= now)
      .map((m) => `${m.app}|${m.sender}`),
  );
  return set.size;
}
