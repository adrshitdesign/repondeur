# Répondeur — adrshitdesign

App perso pour ne plus oublier de répondre à ses messages WhatsApp / iMessage.

- `index.html` + `manifest.webmanifest` + `sw.js` : la PWA (GitHub Pages)
- `supabase/schema.sql` : table `messages`
- `supabase/functions/inbox` : edge function (réception des notifs, liste, répondu, plus tard, compteur)

Le raccourci iPhone « Capture msg » envoie chaque notif WhatsApp/Messages à la fonction `inbox`.
