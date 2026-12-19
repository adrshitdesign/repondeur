// Edge function "inbox" v2 — reçoit les notifs (raccourci iPhone) et sert l'app Répondeur.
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

const CATEGORIES = ["perso", "asso", "clients", "taf"];

// "WhatsApp", "Messages", "Instagram"… -> identifiant court
const normApp = (v: string) => {
  const s = v.toLowerCase();
  if (s.includes("whatsapp")) return "whatsapp";
  if (s.includes("instagram")) return "instagram";
  if (s.includes("message") || s.includes("sms")) return "messages";
  return s || "autre";
};

// ---------- Filtre anti-bruit : renvoie la raison, ou null si le message est à garder
function noise(app: string, sender: string, body: string, subtitle: string): string | null {
  const b = body.toLowerCase();
  const s = sender.toLowerCase();
  // codes de vérification / connexion envoyés par des services (jamais stockés)
  if (/\b\d{4,8}\b/.test(b) &&
      /(votre code|ton code de|your code|code de v[ée]rification|verification code|code de connexion|code de s[ée]curit[ée]|security code|login code|est votre code|is your (verification |security |login )?code|code otp|code d'authentification|ne le partagez|don't share|do not share)/.test(b)) return "code";
  // numéros courts / expéditeurs alphanumériques d'entreprises (ex : 38200, "AMELI", "LaPoste")
  const digits = sender.replace(/[\s+().-]/g, "");
  if (/^\d{3,6}$/.test(digits)) return "numero-court";
  // livraisons, pubs, notifs automatiques : seulement pour les SMS (envoyés par des entreprises)
  if (app === "messages") {
    if (/(votre colis|your parcel|chronopost|colissimo|mondial relay|\bups\b|\bdhl\b|\bdpd\b|point relais|suivi de (votre )?commande|commande n[°o])/.test(b)) return "livraison";
    if (/(stop au \d|stop sms|d[ée]sinscri|offre exclusive|code promo|-\d{2}\s?%)/.test(b)) return "pub";
    if (/(ne pas r[ée]pondre|ne r[ée]pondez pas|no-?reply|message automatique)/.test(b)) return "automatique";
  }
  // Instagram : uniquement les vrais DM (pas les likes, abonnements, commentaires…)
  if (app === "instagram") {
    if (s === "instagram") return "insta-activite";
    if (/^(\S+ )?(a aim[ée]|liked|a comment[ée]|commented|vous a mentionn[ée]|mentioned you|a commenc[ée] [àa] vous suivre|started following|a r[ée]agi [àa] votre|reacted to your|a partag[ée] une publication|vous a identifi[ée]|tagged you|est en direct|is live|a publi[ée])/.test(b)) return "insta-activite";
  }
  // réactions seules (👍 sur un message), "a réagi"
  if (/^(a r[ée]agi|reacted|a aim[ée] un message|liked a message)/.test(b)) return "reaction";
  void subtitle;
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const url = new URL(req.url);
  const token = req.headers.get("x-inbox-token") ?? url.searchParams.get("token");
  if (!token || token !== Deno.env.get("INBOX_TOKEN")) {
    return json({ error: "unauthorized" }, 401);
  }

  const action = url.pathname.split("/").filter(Boolean).pop(); // inbox | count | done | snooze | contact

  // Compteur, en texte brut pour le raccourci de rappel
  if (req.method === "GET" && action === "count") {
    const people = await pendingPeople();
    return new Response(String(people), {
      headers: { ...cors, "Content-Type": "text/plain" },
    });
  }

  // Liste des messages en attente + fiches contacts
  if (req.method === "GET") {
    const [m, c] = await Promise.all([
      db.from("messages").select("*").eq("status", "pending")
        .order("received_at", { ascending: true }).limit(500),
      db.from("contacts").select("*"),
    ]);
    if (m.error) return json({ error: m.error.message }, 500);
    if (c.error) return json({ error: c.error.message }, 500);
    return json({ messages: m.data, contacts: c.data });
  }

  if (req.method !== "POST") return json({ error: "method" }, 405);
  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch {
    return json({ error: "bad json" }, 400);
  }
  const app = clean(body.app, 100);
  const sender = clean(body.sender, 200);

  // Marquer une conversation comme répondue
  if (action === "done") {
    const { error } = await db.from("messages")
      .update({ status: "done", done_at: new Date().toISOString() })
      .eq("status", "pending").eq("app", app).eq("sender", sender);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  // Remettre à plus tard : hours (nombre) ou until (date ISO)
  if (action === "snooze") {
    let until: string;
    if (typeof body.until === "string" && !isNaN(Date.parse(body.until))) {
      until = new Date(body.until).toISOString();
    } else {
      const hours = Math.min(Math.max(Number(body.hours) || 3, 1), 168);
      until = new Date(Date.now() + hours * 3600_000).toISOString();
    }
    const { error } = await db.from("messages").update({ snooze_until: until })
      .eq("status", "pending").eq("app", app).eq("sender", sender);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true, until });
  }

  // Fiche contact : catégorie, VIP, ignoré
  if (action === "contact") {
    const row: Record<string, unknown> = { app, sender, updated_at: new Date().toISOString() };
    if ("category" in body) row.category = CATEGORIES.includes(String(body.category)) ? body.category : null;
    if ("vip" in body) row.vip = !!body.vip;
    if ("muted" in body) row.muted = !!body.muted;
    const { error } = await db.from("contacts").upsert(row, { onConflict: "app,sender" });
    if (error) return json({ error: error.message }, 500);
    // contact ignoré : on retire ses messages en attente
    if (row.muted === true) {
      await db.from("messages").delete().eq("status", "pending").eq("app", app).eq("sender", sender);
    }
    return json({ ok: true });
  }

  // ---------- Réception d'une notif depuis le raccourci
  const normalizedApp = normApp(app);
  const text = clean(body.body);
  const subtitle = clean(body.subtitle, 200);
  if (!sender && !text) return json({ error: "empty" }, 400);

  const reason = noise(normalizedApp, sender, text, subtitle);
  if (reason) return json({ ok: true, ignored: reason });

  const { data: contact } = await db.from("contacts").select("muted")
    .eq("app", normalizedApp).eq("sender", sender || "Inconnu").maybeSingle();
  if (contact?.muted) return json({ ok: true, ignored: "contact-ignore" });

  const { error } = await db.from("messages").insert({
    app: normalizedApp,
    sender: sender || "Inconnu",
    body: text,
    group_name: subtitle || null,
  });
  if (error) return json({ error: error.message }, 500);
  return json({ ok: true });
});

async function pendingPeople() {
  const { data } = await db.from("messages")
    .select("app, sender, snooze_until").eq("status", "pending");
  const now = Date.now();
  const set = new Set(
    (data ?? [])
      .filter((m) => !m.snooze_until || new Date(m.snooze_until).getTime() <= now)
      .map((m) => `${m.app}|${m.sender}`),
  );
  return set.size;
}
