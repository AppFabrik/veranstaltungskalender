import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const ORIGIN = "https://appfabrik.github.io";
const cors = {
  "Access-Control-Allow-Origin": ORIGIN,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin"
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405);
  try {
    const body = await req.json();
    const action = String(body.action || "");
    const eventId = String(body.event_id || "");
    const allowedActions = ["new-submission", "published", "public-key", "public-subscribe", "public-unsubscribe", "admin-status", "admin-subscribe", "admin-unsubscribe"];
    if (!allowedActions.includes(action) || (["new-submission", "published"].includes(action) && !eventId)) return reply({ error: "Ungültige Anfrage." }, 400);

    // Den öffentlichen Schlüssel unabhängig von der Versandkonfiguration ausgeben.
    // So bleibt die Anmeldung erreichbar, auch wenn ein privater Schlüssel korrigiert werden muss.
    const publicKey = Deno.env.get("VAPID_PUBLIC_KEY")!;
    if (action === "public-key") {
      if (!publicKey) return reply({ error: "Öffentlicher Push-Schlüssel fehlt." }, 503);
      return reply({ ok: true, publicKey });
    }

    const url = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const privateKey = Deno.env.get("VAPID_PRIVATE_KEY")!;
    const subject = Deno.env.get("VAPID_SUBJECT") || "mailto:heimburg-information@web.de";
    if (!serviceKey || !publicKey || !privateKey) return reply({ error: "Push-Konfiguration fehlt." }, 503);
    webpush.setVapidDetails(subject, publicKey, privateKey);
    const db = createClient(url, serviceKey, { auth: { persistSession: false } });

    let callerId: string | null = null;
    if (["published", "admin-status", "admin-subscribe", "admin-unsubscribe"].includes(action)) {
      const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      if (!token) return reply({ error: "Bitte zuerst als Kalenderadministrator anmelden." }, 401);
      const { data: userData, error: userError } = await db.auth.getUser(token);
      if (userError || !userData.user) return reply({ error: "Die Anmeldung ist nicht mehr gültig. Bitte erneut anmelden." }, 401);
      callerId = userData.user.id;
      const { data: admin } = await db.from("calendar_admins").select("user_id").eq("user_id", callerId).maybeSingle();
      if (!admin) return reply({ error: "Keine Berechtigung für Kalender-Push." }, 403);
    }

    if (action === "admin-status") {
      const endpoint = body.endpoint;
      if (typeof endpoint !== "string" || !endpoint || endpoint.length > 3000) return reply({ ok: true, subscribed: false });
      const { data, error } = await db.from("calendar_push_subscriptions").select("id")
        .eq("endpoint", endpoint).eq("subscriber_type", "admin").is("event_id", null).maybeSingle();
      if (error) throw error;
      return reply({ ok: true, subscribed: !!data });
    }
    if (action === "admin-subscribe") {
      const sub = body.subscription;
      if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth || typeof sub.endpoint !== "string" || sub.endpoint.length > 3000) return reply({ error: "Ungültiges Push-Abonnement." }, 400);
      const { data: existing, error: lookupError } = await db.from("calendar_push_subscriptions").select("id")
        .eq("endpoint", sub.endpoint).eq("subscriber_type", "admin").is("event_id", null).maybeSingle();
      if (lookupError) throw lookupError;
      const write = existing
        ? await db.from("calendar_push_subscriptions").update({ p256dh: sub.keys.p256dh, auth: sub.keys.auth, updated_at: new Date().toISOString() }).eq("id", existing.id)
        : await db.from("calendar_push_subscriptions").insert({ endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, subscriber_type: "admin", event_id: null });
      if (write.error) throw write.error;
      return reply({ ok: true, subscribed: true });
    }
    if (action === "admin-unsubscribe") {
      const endpoint = body.endpoint;
      if (typeof endpoint !== "string" || !endpoint || endpoint.length > 3000) return reply({ error: "Ungültiges Push-Abonnement." }, 400);
      const { error } = await db.from("calendar_push_subscriptions").delete().eq("endpoint", endpoint).eq("subscriber_type", "admin").is("event_id", null);
      if (error) throw error;
      return reply({ ok: true, subscribed: false });
    }

    if (action === "public-subscribe") {
      const sub = body.subscription;
      if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth || typeof sub.endpoint !== "string" || sub.endpoint.length > 3000) return reply({ error: "Ungültiges Push-Abonnement." }, 400);
      const { data: existing, error: lookupError } = await db.from("calendar_push_subscriptions").select("id")
        .eq("endpoint", sub.endpoint).eq("subscriber_type", "public").is("event_id", null).maybeSingle();
      if (lookupError) throw lookupError;
      const write = existing
        ? await db.from("calendar_push_subscriptions").update({ p256dh: sub.keys.p256dh, auth: sub.keys.auth, updated_at: new Date().toISOString() }).eq("id", existing.id)
        : await db.from("calendar_push_subscriptions").insert({ endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, subscriber_type: "public", event_id: null });
      if (write.error) throw write.error;
      return reply({ ok: true, subscribed: true });
    }
    if (action === "public-unsubscribe") {
      const endpoint = body.endpoint;
      if (typeof endpoint !== "string" || !endpoint || endpoint.length > 3000) return reply({ error: "Ungültiges Push-Abonnement." }, 400);
      const { error } = await db.from("calendar_push_subscriptions").delete().eq("endpoint", endpoint).eq("subscriber_type", "public").is("event_id", null);
      if (error) throw error;
      return reply({ ok: true, subscribed: false });
    }

    const { data: event, error: eventError } = await db.from("events")
      .select("id,title,location,start_at,status,submitter_name,admin_push_sent_at,submitter_push_sent_at,public_push_sent_at")
      .eq("id", eventId).maybeSingle();
    if (eventError || !event) return reply({ error: "Veranstaltung nicht gefunden." }, 404);
    if (action === "new-submission" && event.status !== "pending") return reply({ error: "Einreichung ist nicht mehr offen." }, 409);
    if (action === "published" && event.status !== "published") return reply({ error: "Veranstaltung ist nicht veröffentlicht." }, 409);

    const date = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short" }).format(new Date(event.start_at));
    const baseUrl = ORIGIN + "/veranstaltungskalender/";
    const sendTo = async (rows: any[], payload: string) => {
      let sent = 0, removed = 0, failed = 0;
      for (const sub of rows) {
        try {
          await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, { TTL: 300 });
          sent++;
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) {
            await db.from("calendar_push_subscriptions").delete().eq("id", sub.id);
            removed++;
          } else failed++;
        }
      }
      return { sent, removed, failed };
    };

    if (action === "new-submission") {
      if (body.subscription?.endpoint && body.subscription?.keys?.p256dh && body.subscription?.keys?.auth) {
        const { data: existing } = await db.from("calendar_push_subscriptions").select("id")
          .eq("endpoint", body.subscription.endpoint).eq("subscriber_type", "submitter").eq("event_id", eventId).maybeSingle();
        if (!existing) await db.from("calendar_push_subscriptions").insert({
          endpoint: body.subscription.endpoint, p256dh: body.subscription.keys.p256dh,
          auth: body.subscription.keys.auth, subscriber_type: "submitter", event_id: eventId
        });
      }
      const { data: admins, error: adminError } = await db.from("calendar_push_subscriptions")
        .select("id,endpoint,p256dh,auth").eq("subscriber_type", "admin").is("event_id", null);
      if (adminError) throw adminError;
      const adminResult = event.admin_push_sent_at ? { sent: 0, removed: 0, failed: 0 } :
        await sendTo(admins || [], JSON.stringify({ title: "Neuer Veranstaltungsvorschlag", body: event.title + " · " + (event.submitter_name || "Neue Einreichung"), url: baseUrl, tag: "event-new-" + eventId }));
      if (!event.admin_push_sent_at) await db.from("events").update({ admin_push_sent_at: new Date().toISOString() }).eq("id", eventId);
      const { data: submitters } = await db.from("calendar_push_subscriptions").select("id,endpoint,p256dh,auth")
        .eq("subscriber_type", "submitter").eq("event_id", eventId);
      const submitterResult = event.submitter_push_sent_at ? { sent: 0, removed: 0, failed: 0 } :
        await sendTo(submitters || [], JSON.stringify({ title: "Vorschlag eingegangen", body: "Danke! „" + event.title + "“ wurde zur Prüfung übermittelt.", url: baseUrl, tag: "event-received-" + eventId }));
      if (!event.submitter_push_sent_at) await db.from("events").update({ submitter_push_sent_at: new Date().toISOString() }).eq("id", eventId);
      const { data: publicSubscribers, error: publicError } = await db.from("calendar_push_subscriptions")
        .select("id,endpoint,p256dh,auth").eq("subscriber_type", "public").is("event_id", null);
      if (publicError) throw publicError;
      const publicResult = event.public_push_sent_at ? { sent: 0, removed: 0, failed: 0 } :
        await sendTo(publicSubscribers || [], JSON.stringify({ title: "Neue Veranstaltung in Heimburg", body: event.title + " · " + date, url: baseUrl, tag: "event-public-" + eventId }));
      if (!event.public_push_sent_at) await db.from("events").update({ public_push_sent_at: new Date().toISOString() }).eq("id", eventId);
      return reply({ ok: true, admin: adminResult, submitter: submitterResult, public: publicResult });
    }

    const { data: submitters, error: subError } = await db.from("calendar_push_subscriptions")
      .select("id,endpoint,p256dh,auth").eq("subscriber_type", "submitter").eq("event_id", eventId);
    if (subError) throw subError;
    const result = await sendTo(submitters || [], JSON.stringify({
      title: "Veranstaltung veröffentlicht",
      body: "Dein Vorschlag „" + event.title + "“ wurde freigegeben.",
      url: baseUrl,
      tag: "event-published-" + eventId
    }));
    return reply({ ok: true, ...result });
  } catch (error) {
    console.error("calendar-push:", error);
    return reply({ error: (error as Error).message || "Push-Versand fehlgeschlagen." }, 500);
  }
});